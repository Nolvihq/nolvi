## Summary

<!-- What changes and why, in a few lines. -->

## Related issue

<!-- Closes #123, or "none". -->

## How to test

<!-- Commands or steps a reviewer can run, and what they should see. -->

## Checklist

- [ ] Tests are added or updated, or the description explains why none are needed.
- [ ] Code that touches tenant data goes through `forOrg(orgId)` and has a negative test: a user of another organisation cannot read or change it.
- [ ] Translations are updated together: FR and EN catalogues, with no hardcoded user-facing text.
- [ ] Schema changes are a migration applied with `prisma migrate deploy`, never `prisma db push`.
- [ ] No secret, token, credential or private path is committed (including in test fixtures and logs).
- [ ] MCP tools and API endpoints never issue, send, sign, delete or transmit business documents (drafts only): `DELETE /api/v1/webhooks/{id}` and `PATCH /api/v1/deals/{id}` are the only exceptions, as configuration and CRM data.
- [ ] Documentation for contributors and operators is written in English.
- [ ] Commits carry no `Co-Authored-By` trailer or other AI attribution.
- [ ] I have signed the CLA (see [CONTRIBUTING.md](../CONTRIBUTING.md)); the CLA check on this pull request passes.
