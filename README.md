# PocketBase Bulk Import Studio

Browser-based Next.js app for importing CSV or JSON data into existing PocketBase collections.

## What it does

- connects to a PocketBase instance with a superuser login or existing auth token
- fetches collections and field schemas from PocketBase
- parses CSV or JSON in the browser for preview before import
- auto-maps matching column names to PocketBase fields
- runs dry previews or real imports in batches through Next.js API routes
- shows row-level import failures so you can retry only the bad rows

## Getting started

```bash
npm install
npm run dev
```

Open `http://localhost:3000`.

## Import flow

1. Enter your PocketBase URL.
2. Authenticate with either a superuser email/password or a valid token.
3. Pick the target collection.
4. Upload a `.csv` or `.json` file.
5. Review or adjust the field mapping.
6. Run a dry preview first, then switch it off to perform the actual import.

## Notes

- CSV headers are used as source column names.
- JSON can be an array of objects or newline-delimited JSON.
- Multi-select `select` and `relation` fields accept values split by `|` or `,`.
- Empty string values are sent as `null` for most field types.
- File uploads are not implemented yet; this version is focused on text, number, bool, select, relation, and JSON-like fields.

## PocketBase auth

The app tries these auth endpoints in order for compatibility:

1. `/api/collections/_superusers/auth-with-password`
2. `/api/admins/auth-with-password`

Use a local deployment or trusted environment when entering credentials.
