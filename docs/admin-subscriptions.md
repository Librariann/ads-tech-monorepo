# Platform administration

Platform administration is separate from workspace roles. A workspace owner or
admin cannot grant subscriptions unless their user also has `is_platform_admin`.

After the schema change is applied, promote an existing account from a trusted
shell on the backend host:

```bash
npm run admin:set -- operator@example.com true
```

Use `false` to remove the privilege. The guard reads the user from the DB on
every authenticated request, so demotion takes effect without token rotation.
There is no public role-granting endpoint.

The frontend admin page is `/admin`. It lists users, account status, active
workspace memberships, and each workspace's current subscription. The grant
action requires an active plan, end date within 366 days, and a reason of at
least 10 characters. Revoke replaces a manual paid subscription with Starter.
Both actions use request IDs for retries and write an audit log in the same
transaction as the subscription change. An open provider subscription or an
in-progress payment blocks manual changes.
Expired manual subscriptions are checked once a minute and replaced with a
fresh Starter subscription in a DB transaction. The automatic change is also
audited as a system action.

The existing application uses TypeORM `synchronize: true`. The included
migration covers only the platform admin column and manual-action index for an
existing database. A complete migration baseline is still required before
switching production to `synchronize: false`.
