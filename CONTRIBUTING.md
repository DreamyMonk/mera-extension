# Contributing

Bug reports, ideas and pull requests are welcome.

## Before you start

- For a bug, open an issue with the steps to reproduce it. Remove private data from screenshots.
- For a larger change, open an issue first so we can agree on the approach.
- For a security problem, follow [SECURITY.md](SECURITY.md) instead.

## Make a change

1. Fork the repo and create a branch.
2. Follow the setup steps in the [README](README.md).
3. Keep the pull request to one change, and say how you tested it.
4. Run the checks:

   ```bash
   npm run build
   node --check extension/sidepanel.js
   ```

## Rules for the code

- Vault data must never reach the model, the network or the logs.
- In Suggest mode, anything that changes a page needs approval. In Auto mode, payments and purchases still do.
- Mira works in its own tabs. Don't give it access to the user's other tabs.
- Keep features useful for any type of business. Advice for one type belongs in `src/background/profile.js`.
- Never commit `.env` or any key.

## License

By contributing, you agree that your work is licensed under the [AGPL-3.0](LICENSE), like the rest of the project.
