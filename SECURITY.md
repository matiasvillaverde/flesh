# Security

## Report privately

[Open a private vulnerability report on GitHub](https://github.com/matiasvillaverde/flesh/security/advisories/new). Please use the private form for suspected security issues. A public issue is suitable for ordinary bugs with fictional examples.

Include the commit, operating system, Node and Blood versions, steps with made-up data, the observed result and the expected boundary. Keep launch links, sign-in or callback URLs, authorization headers, account details, databases, notes, exports, screenshots and unredacted logs out of the report.

If a credential has been exposed, revoke it with the issuer. If a dashboard link has been exposed, stop Flesh to invalidate that session. Restart it for a fresh link. Treat any copied data as potentially disclosed.

## Scope

Flesh is an experimental, single-user local app. Security fixes target the current `main` branch. Run it from a trusted checkout on a computer you control. Keep the operating system, browser and Node runtime patched.

- **Local access.** The server listens on IPv4 loopback. A random capability in the printed URL grants access to the whole dashboard. The page removes the fragment from the address bar and keeps the capability in tab session storage. Protect your terminal, browser profile and clipboard. Never forward the port or publish the dashboard behind a proxy.
- **Storage.** SQLite stores entries, pending edits, minimal activity receipts, registration identifiers and account labels, which can include email addresses. These files are plaintext. Keep the data directory and its parents private, use disk encryption and protect backups. A process running as you can access your files. Deleting a record cannot erase screenshots, backups or earlier exports.
- **Native engine.** [Blood is pre-alpha](https://github.com/anomalyco/blood/blob/v0.0.23/.github/SECURITY.md). Build only reviewed checkouts. On Linux the host uses `/usr/bin/bwrap` when present to run the engine without networking or access to your home. If Bubblewrap is missing, the child runs with your ordinary OS privileges. If installed but unusable, engine calls fail. Check `./flesh doctor` before using private material.
- **Models.** Local mode sends the selected input to a loopback service. That service controls its own logs and outbound connections. In ChatGPT mode, signing in and loading models contact OpenAI. Each inference needs a separate, single-use preview that expires after two minutes. OpenAI may count an interrupted request. Check Activity and plan usage before deciding to retry.
- **Credentials.** The host keeps provider tokens in memory. Account registration data persists between runs. Sign out while online to request revocation. Closing the process drops its credentials without requesting revocation. If sign-out is unconfirmed, check access in your provider account.
- **Untrusted text.** Imported notes and model output can be inaccurate or malicious. Review sources and text before acting. Model output has no permission to edit your daybook or run commands. Confirm saved changes in the dashboard or CLI.

## Public page reads

[Blood Browser is experimental and unaudited](https://github.com/context-dot-dev/blood-browser/tree/v0.1.12). Only open public links you trust. A link can reveal personal information through its hostname or path even without a query string. The DNS resolver sees the hostname. The destination sees the IP, hostname and path. Opening the source link in your usual browser is a separate visit with that browser's cookies and permissions.

- **Trigger.** Blood recognizes a direct page command or a question about a URL. Never submit untrusted text as a command. No model or page has a browser handle. Set `FLESH_BROWSER=off` at build time and runtime to disable the feature.
- **Network.** The host makes one credential-free HTTPS GET. It checks all resolved IPv4 addresses, rejects special ranges, connects to a checked IP and validates TLS against the original hostname. It follows no redirects. Response size, type and time are bounded. The reader does not support private portals or corporate proxies.
- **Rendering.** Flesh verifies the pinned executable and passes it and the HTML into a separate Bubblewrap namespace. There is no host network, home directory, user profile, page script execution or inherited environment. The renderer has read-only system libraries, a private temporary directory and resource limits. A failed sandbox check disables the read. No unsandboxed fallback runs.
- **Data.** The host holds temporary copies in memory. A selected model receives the question, source URL, title, timestamp and a bounded passage. The page cannot add other sources, request a second page or grant permission to save. Model answers can still be misled by page text. Check the displayed source. Saving to the Vault follows the usual local review process.
