# 07 — Events (Kafka)

Every change to portal data is published as an event, so other services (Work, Notification, Automation, search) can react without calling Platform. This page is the contract for producers and consumers.

## How an event travels

```
service method ──(same DB transaction)──▶ outbox_event row
                                              │  OutboxRelay polls every 1 s
                                              ▼
                              BrokerPublisher (Kafka, acks=all) ──▶ topic projecty.<aggregate>
                                              │ broker confirmed
                                              ▼
                                  outbox_event.published_at set
```

- **Same transaction.** `OutboxWriteService.publish` only works inside the transaction of the change it describes (`MANDATORY`). A rollback removes the event, so nothing is published for a change that didn't happen. The 409 on a duplicate invite leaves no event.
- **After commit.** The relay reads the oldest unpublished rows (`ORDER BY created_at, id`, `FOR UPDATE SKIP LOCKED`), sends each, and marks it published only after Kafka acknowledges it. If Kafka is down the API keeps working, rows wait, and they are sent when it returns.
- **Delivery is at least once** (SEC-BR-07). A crash between the broker's ack and the commit of `published_at` sends the event again with the same `eventId`. **Consumers must drop duplicates by `eventId`.**
- **Order is per aggregate.** The message key is the aggregate id and the topic has several partitions, so events of one item arrive in order; events of different items may not.
- **Audit is separate.** `audit_event` is the synchronous, append-only security record (SEC-BR-06). It is not built from these events.

## Envelope

Every message value is JSON with these fields:

| Field | Meaning |
|---|---|
| `eventId` | Unique id (the outbox row id). The deduplication key. |
| `type` | `{Aggregate}{PastTenseVerb}`, for example `UserDeactivated` |
| `version` | Payload version of this event type, currently `1` |
| `occurredAt` | When the change was committed (UTC, ISO-8601) |
| `portalId` | The tenant, or null for platform-level events |
| `aggregateType`, `aggregateId` | What changed (`PORTAL`, `MEMBER`, `INVITATION`) and its id |
| `actor` | `{userId, name}` of who caused it; missing when the system did |
| `payload` | The event's own data: ids and before/after values, never emails, tokens or free text |

Kafka headers repeat `eventId`, `eventType`, `version` and `portalId`, so a consumer can filter without parsing the body.

**Topics:** one per aggregate type, `projecty.` plus the lower-cased type: `projecty.portal`, `projecty.member`, `projecty.invitation`. Kafka does not create topics on its own (auto-create is off), so a new aggregate must be added to `projecty.broker.topics` in `application.yml`.

## Events today

| Event | Topic | Raised when | Payload |
|---|---|---|---|
| `PortalCreated` | portal | A portal is created | `portalId`, `slug`, `ownerUserId` |
| `PortalSettingsChanged` | portal | Portal settings change | `portalId`, `changes` (readable before → after text) |
| `UserInvited` | invitation | An invitation is sent | `portalId`, `invitationId`, `profileId`, `invitedByUserId` |
| `InvitationRevoked` | invitation | A pending invitation is revoked | `portalId`, `invitationId`, `revokedByUserId` |
| `UserActivated` | member | A user joins (invitation accepted), is reactivated, or a portal's owner is set up | `portalId`, `userId`, `profileId`, `profileKey`, `permissions` (sorted names) (+ `actorUserId` on reactivation) |
| `UserProfileChanged` | member | A member's profile changes | `portalId`, `userId`, `actorUserId`, `fromProfileId`, `toProfileId`, `profileKey`, `permissions` (of the new profile) |
| `UserDeactivated` | member | A member is deactivated | `portalId`, `userId`, `actorUserId` |

`profileKey` and `permissions` were added to `UserActivated` and `UserProfileChanged` for the Work service, which keeps its own copy of who may do what (no version bump: adding a field is not breaking). Events written before that carry only `profileId`; Flyway `V8` announced every active member again with the new fields (`"backfill": true`), so a consumer that reads from the start ends with the permissions. A new portal's owner now gets a `UserActivated` too.

### API key events

Published by Platform through its outbox, topic `projecty.apikey` (aggregate `APIKEY`, message key = key id). Work consumes them (group `work-service`) into its own `api_key_access` table so it can check an API key without calling Platform.

| Event | Raised when | Payload |
|---|---|---|
| `ApiKeyCreated` | An Admin creates an API key | `portalId`, `keyId`, `keyHash`, `name`, `permissions` (sorted names), `createdBy`, `expiresAt` (or null) |
| `ApiKeyRevoked` | A key is revoked | `portalId`, `keyId`, `revokedByUserId` |

`keyHash` is the SHA-256 of the key's secret. This is the one exception to "no tokens in payloads": the secret is 256 random bits, so the hash cannot be turned back into a usable key, and consumers need it to recognise the key. The secret itself never leaves Platform's response to the Admin who created it. Revoking also writes `denylist:apikey:{keyId}` in the shared Redis (1 hour), so a revoked key stops working before every consumer has applied the event.

### Work service events

Published by `work-service` through its own outbox, topic `projecty.project` (aggregate `PROJECT`, message key = project id). Payloads carry ids and the project key, no personal data.

| Event | Raised when | Payload |
|---|---|---|
| `ProjectCreated` | A project is created | `portalId`, `projectId`, `key`, `ownerUserId` |
| `ProjectUpdated` | Name, description, owner, dates or visibility change | `portalId`, `projectId`, `key`, `changes` (field names) |
| `ProjectStatusChanged` | The status changes | `portalId`, `projectId`, `key`, `fromStatus`, `toStatus` |
| `ProjectTrashed` | The project is moved to the trash | `portalId`, `projectId`, `key` |
| `ProjectRestored` | The project is restored from the trash | `portalId`, `projectId`, `key` |
| `ProjectMemberAdded` | A person joins the project | `portalId`, `projectId`, `key`, `userId`, `role` |
| `ProjectMemberRemoved` | A person leaves the project | `portalId`, `projectId`, `key`, `userId` |

#### Custom field events (Work, topic `projecty.field`)

Aggregate `FIELD`, message key = field id. Payloads carry ids, `entityType` and `apiName` only.

| Event | Raised when | Payload |
|---|---|---|
| `FieldCreated` | A custom field is defined | `portalId`, `fieldId`, `entityType`, `apiName` |
| `FieldUpdated` | Label, rules, default, a choice, or the field is activated again | same |
| `FieldDeactivated` | A field is hidden (its answers are kept) | same |
| `FieldDeleted` | A field is deleted and its answers removed | same |

#### Layout events (Work, topic `projecty.layout`)

Aggregate `LAYOUT`, message key = layout id. Payloads carry ids only: `portalId`, `layoutId`, `entityType`, and `change`
(`created`, `saved`, `default`, `activated`, `deactivated`).

| Event | Raised when |
|---|---|
| `LayoutCreated` | A layout is created, cloned, or the default layout is created the first time it is needed |
| `LayoutUpdated` | A layout is saved, becomes the default, is activated or deactivated |

`ProjectLayoutChanged` (aggregate `PROJECT`, topic `projecty.project`; payload `portalId`, `projectId`, `key`,
`fromLayoutId`, `toLayoutId`) is raised when a project is moved to another layout.

Changes to the answers themselves are reported by the module that owns the record: `ProjectUpdated` lists
`custom field <api_name>` among its `changes`.

Platform added the permissions `CUSTOM_FIELDS_VIEW` (every profile) and `CUSTOM_FIELDS_MANAGE` (Admin) in Flyway `V9`,
which also announced every active member again with their permissions (`"backfill": true`).

`LayoutUpdated` with `change: "statuses"` is also raised when a status of a TASK layout is added, edited, deleted or reordered.
`ProjectLayoutChanged` for a project's task layout carries `entityType: "TASK"`.

#### Task events (Work, topic `projecty.task`)

Aggregate `TASK`, message key = task id. Payloads carry ids and the display key only (`portalId`, `taskId`, `projectId`,
`key` such as `WEB-T42`), plus:

| Event | Raised when | Extra payload |
|---|---|---|
| `TaskCreated` | A task or subtask is created | `listId`, `parentId`, `statusId` |
| `TaskUpdated` | Title, description, priority, dates, work hours, completion, owners, tags, followers, list, parent, layout or a custom answer change | `changes` (field names; `customValues.<api_name>` for answers) |
| `TaskStatusChanged` | The status changes | `fromStatusId`, `toStatusId` |
| `TaskClosed` | The status moves from an Open to a Closed type | none |
| `TaskReopened` | The status moves from a Closed to an Open type | none |
| `TaskTrashed` | A task is trashed (one event per task, subtasks included) | `withParent` |
| `TaskRestored` | A task is restored (one event per task) | `withParent` |
| `TaskCommentAdded` | A comment is added | `commentId` |
| `TaskCommentUpdated` | A comment is edited | `commentId` |
| `TaskCommentDeleted` | A comment is deleted | `commentId` |

#### Task list events (Work, topic `projecty.tasklist`)

Aggregate `TASKLIST`, message key = list id. Payload: `portalId`, `taskListId`, `projectId`, `change`.

| Event | Raised when |
|---|---|
| `TaskListCreated` | A list is created (also the default list "General") |
| `TaskListUpdated` | A list is renamed, changes visibility, is unarchived or the lists are reordered |
| `TaskListArchived` | A list is archived |

#### View events (Work, topic `projecty.view`)

Aggregate `VIEW`, message key = view id. Payload: `portalId`, `viewId`, `entityType` (`PROJECT` or `TASK`), `change`. Saved views hold no free text in events (the name is not sent). Reads and the list queries themselves raise no events.

| Event | Raised when |
|---|---|
| `ViewCreated` | A saved view is created |
| `ViewUpdated` | A view is renamed or its filters, columns, sort or grouping change |
| `ViewShared` | A view is shared with the portal or becomes private again (`change` is `shared` or `private`) |
| `ViewDeleted` | A view is deleted |

Platform added `TASKS_VIEW`, `TASKS_CREATE`, `TASKS_EDIT`, `TASKS_DELETE` in Flyway `V10` (with another backfill of member events).

Work is also a **consumer**: group `work-service` reads `projecty.member` from the start (`auto-offset-reset: earliest`), drops repeated `eventId`s using its `processed_event` table, and applies `UserActivated`, `UserProfileChanged` and `UserDeactivated` to its `member_access` table.

### Automation service events

Published by `automation-service` (NestJS, MongoDB) through its own outbox (a MongoDB collection with the same envelope; a relay with a Redis leader lock sends the rows to Kafka after the commit). Message key = the aggregate id; payloads carry ids and names of things, never workflow data or run data.

| Event | Topic | Aggregate | Raised when | Payload |
|---|---|---|---|---|
| `WorkflowCreated` | `projecty.workflow` | `WORKFLOW` | A workflow is created or duplicated | `portalId`, `workflowId`, `name` (+ `copiedFrom`) |
| `WorkflowUpdated` | `projecty.workflow` | `WORKFLOW` | A draft is saved (editors autosave, so expect many) | `portalId`, `workflowId`, `revision`, `changes` (`name`, `nodes`, `connections`, `retention`) |
| `WorkflowPublished` | `projecty.workflow` | `WORKFLOW` | A version is published | `portalId`, `workflowId`, `versionNo`, `triggerType` |
| `WorkflowUnpublished` | `projecty.workflow` | `WORKFLOW` | A workflow stops being live | `portalId`, `workflowId` |
| `WorkflowDeleted` | `projecty.workflow` | `WORKFLOW` | A workflow and its runs are deleted | `portalId`, `workflowId`, `name` |
| `VariableCreated` | `projecty.variable` | `VARIABLE` | A portal variable is created | `portalId`, `variableId`, `name`, `secret` |
| `VariableUpdated` | `projecty.variable` | `VARIABLE` | A variable's value, secret flag or description changes | `portalId`, `variableId`, `name`, `secret`, `changes` (`value`, `secret`, `description`) |
| `VariableDeleted` | `projecty.variable` | `VARIABLE` | A variable is deleted | `portalId`, `variableId`, `name` |
| `ExecutionStarted` | `projecty.execution` | `EXECUTION` | A run is queued (test or live) | `portalId`, `executionId`, `workflowId`, `mode` |
| `ExecutionFinished` | `projecty.execution` | `EXECUTION` | A run ends | `portalId`, `executionId`, `workflowId`, `mode`, `status` (`success`, `error`, `canceled`) |

Automation is also a **consumer**, with two groups: `automation-service-access` reads `projecty.member` (permissions and membership, like Work) and `automation-service` reads `projecty.task`, `projecty.project` and `projecty.member` to start LIVE runs of published workflows whose trigger node listens for the event (Task Event, Project Event, User Event nodes). Both start from the beginning, drop repeats by `eventId` (per workflow for triggers, so one failed start is retried alone), ignore unknown types and fields, and only act inside the event's own portal. A run started by an event is stored with the record the event was about (`subject`: type, id, key, project id), so each task and project can list its own runs. Kafka headers `correlationId` and `depth` are honoured: a chain deeper than 5 stops (AUT-BR-03). The Task, Project and User Event nodes use the payload keys documented above (`taskId`, `projectId`, `key`, `fromStatus`, `toStatus`, `userId`, `profileKey`).

Platform added `AUTOMATION_VIEW` (Admin, Manager, Employee), `AUTOMATION_MANAGE` and `AUTOMATION_EXECUTE` (Admin, Manager) in Flyway `V11` (with another backfill of member events).

## Notification events (Notification service)

Published by the Notification service through its own outbox, topic `projecty.notification` (aggregate `NOTIFICATION`, message key = portal id). Payloads never contain credentials.

| Event | Topic | Aggregate | Raised when | Payload |
|---|---|---|---|---|
| `EmailSettingsChanged` | `projecty.notification` | `NOTIFICATION` | A portal saves one of its email accounts (adds, edits, switches it on or off, or makes it the default; a portal can have several) | `portalId`, `setting` (`email`), `accountId`, `provider`, `enabled` |
| `EmailSettingsRemoved` | `projecty.notification` | `NOTIFICATION` | A portal removes one of its email accounts (with none left it goes back to the platform default) | `portalId`, `setting` (`email`), `accountId` |

Notification is also a **consumer**: group `notification-service` reads `projecty.member` (permissions and membership, like Work). Platform added `NOTIFICATION_MANAGE` (Admin only) in Flyway `V13`, with a backfill of the active Admins' member events.

## Rules for producers

1. Every service method that creates, updates or deletes portal data publishes in the same transaction through `OutboxWriteService` (`modules/outbox/api`). Never call Kafka directly.
2. Name events for what happened, in the past tense: `TaskAssigned`, not `TaskUpdate`. Where search, the activity stream or sync need it, also publish the generic `{Aggregate}Created`, `{Aggregate}Updated`, `{Aggregate}Deleted`; Updated carries only the changed fields as before/after, Deleted carries ids only.
3. Put the event and aggregate names in `modules/shared/constants/OutboxEventConstants` (the constants are used by more than one module).
4. A new aggregate type needs its topic in `projecty.broker.topics`.
5. A breaking payload change adds a new `version` for that event type (and a new constant); don't change `version 1` in place. Adding a field is not breaking.
6. Keep PII out of payloads. Consumers fetch details through the owning service's API.

## Rules for consumers

- Deduplicate by `eventId`; handlers must be safe to run twice.
- Use your own consumer group, so each service reads every event.
- Ignore unknown fields and unknown `type`s.
- Filter by `portalId` for tenant-specific work; never act on another tenant's event.

## Replay and backfill

Migration `V7` prepared the first delivery:
- Events written while the broker seam only logged were marked published but never delivered, so they were reset and sent again (same `eventId`).
- Data created before the outbox existed (Slices 1–4) was announced once as a snapshot: `PortalCreated`, `UserActivated`, `UserDeactivated`, `UserInvited`, `InvitationRevoked`. These carry `"backfill": true` in the payload and their original timestamps. Profile-change history from before the outbox can't be recovered, so `UserActivated` carries the member's current profile.

Published rows are deleted after `projecty.outbox.retention` (default 7 days). Kafka keeps messages for 7 days locally; a consumer that needs older history has to be started within that window or fed by a new backfill.

## Redis keys (shared contract)

Redis is not a message bus here and nothing is the source of truth in it, but one key is shared between services, so its format is a contract like an event.

| Key | Written by | Read by | Value and lifetime |
|---|---|---|---|
| `denylist:sid:{sessionId}` | Platform, when a session ends (logout, refresh-token reuse, password reset, support session ended, admin logout) | Platform and Work, in the JWT validator | `1`, for the access-token lifetime (`projecty.token.access-token-ttl`, 15 min) |

The Automation service reads this key too (its own JWT check) and keeps its own keys under `automation:` in two Redis instances: the shared one for the membership cache (`automation:access:{portal}:{user}`) and its own queue Redis (BullMQ, `noeviction`) for jobs, progress channels (`automation:exec:{id}`), the cancel flag and the test-webhook listener.

Every other key belongs to one service and is prefixed with it. Platform: `platform:access:…`, `platform:ratelimit:…`, `platform:user:{id}`, `platform:me:{user}`, `platform:portal:{id}`, `platform:portal-current:{id}`, `platform:portals:{user}`, `platform:portal-me:{portal}:{user}`, `platform:resp:members|profiles|invitations:{portal}[:{version}]` and the versions `platform:members:{portal}:ver`, `platform:invitations:{portal}:ver`. Work: `work:access:…`, `work:defs:{portal}:…`, `work:visible:…`, `work:resp:project|projects|task|tasks:…`, `work:taskproj:{portal}:{task}` and the versions `work:proj:{portal}:{project}:ver`, `work:projtasks:{portal}:{project}:ver`, `work:projlist:{portal}:ver`. Rules:
- Changing the format of `denylist:sid:` is a breaking change for Work: change both services in one release.
- Redis may be down. Writers and readers both treat an unavailable Redis as "nothing there", so a revoked token then lives until its normal expiry.
- Both services must use the same Redis instance (same host and password), otherwise the denylist never reaches Work.

## Known limits

- An event that can never be published (a topic missing from the list, a message over 1 MB) stays at the head of the queue and the relay logs a warning on every poll, so later events wait. A dead-letter table is future work.
- Ordering by `created_at` is per aggregate in practice. Two concurrent transactions touching the same aggregate are serialized by the database, but a different aggregate can commit slightly out of order. Consumers must not assume a global order.
- Local Kafka is one node with replication factor 1. Replication, TLS and authentication come with deployment.
