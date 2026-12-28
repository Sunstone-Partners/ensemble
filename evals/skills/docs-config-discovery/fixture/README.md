# parceldesk

Back office for small parcel depots. Each depot company is a tenant.

- `src/auth` signs people in.
- `src/labels` prints shipping labels.
- `src/pickup` books pickups.
- `src/export` builds the export menu.
- `src/records` purges old shipment records.

Feature flags live in `src/flags.js`, per-tenant settings in `src/tenant-settings.js`, and process configuration in `src/config.js`.
