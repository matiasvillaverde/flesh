<img align="right" src="web/icon.svg" width="72" alt="">

# Flesh

A local-first personal assistant for deciding what to do next. Keep a task list, a few things worth remembering and a vault of Markdown notes. Every change to a saved entry goes through review.

[Blood](https://github.com/anomalyco/blood) ranks tasks, searches your daybook and compares options offline. Ask [Blood Browser](https://bloodbrowser.context.dev/) to read a public page, then ask a local model or ChatGPT about the source. Reading a page needs no account or model.

**Early prototype for one person on Linux.** The vault is a plaintext SQLite database. Keep passwords and other secrets in a password manager.

## Try it

You need Linux x86-64, Node.js 24.13 or newer with built-in SQLite, npm, Clang and **Blood 0.0.23**. [Install the pinned compiler](#blood-on-linux-x86-64) if needed. Install Bubblewrap at `/usr/bin/bwrap` and util-linux with `/usr/bin/prlimit` to read web pages. Without Bubblewrap the decision engine runs with your user's permissions and browsing stays unavailable.

```sh
git clone https://github.com/matiasvillaverde/flesh.git
cd flesh
npm ci --ignore-scripts
./flesh build
./flesh doctor
./flesh demo
```

Open the private link printed in your terminal on the same computer. Keep it private. Anyone on the machine with that link can use the dashboard while it runs.

The demo starts with a fictional island trip. Type `Find ferry` and open the result to see the last return crossing. Then try these requests.

| Request | What to look for |
| --- | --- |
| `What should I do first?` | A task and the reason it comes first. |
| `Read https://bloodbrowser.context.dev/` | Text from one public page, with the original address and time. |
| `Remind me to reserve space for two bikes tomorrow at 9am` | Check the local date in the preview and approve the task. |
| `Remember Coffee = Flat white for 30 days` | A preference you can correct, expire or forget. |
| `Note Route \| Leave via the north gate.` | A note you can export as Markdown. |
| `Weigh Train: 4,2,1 \| Car: 5,4,3` | Train wins 5 to 3. Open **Compare** and change the scores to see why. |

Compare takes two to six choices. Rate each choice from 1 to 5 for value, effort and risk. The score is **2 × value − effort − risk**. Lower risk breaks a tie, then lower effort.

Press **Ctrl+C** for a normal shutdown. The demo removes its temporary daybook and has ChatGPT sign-in disabled. Run `./flesh` to start your own persistent daybook. It starts empty.

## Read a page

Choose **Browse** in the question box or type `/browse https://bloodbrowser.context.dev/`. A page read contacts the named site. Use public links you trust. A link pasted alone, a note, a task and a search never start a visit.

- **Just read.** `Read https://example.com/` shows the page even with **No model** selected. The site sees your IP and the requested path. Flesh sends no cookies, account credentials, question or daybook entries to the site.
- **Ask a question.** With a model selected, try `/browse https://bloodbrowser.context.dev/ Which automation frameworks does it support?` or `Summarize https://bloodbrowser.context.dev/`. The answer includes a source you can inspect. ChatGPT gets the request only after **Send once**. Reading the site happens before that review.
- **Follow up.** Choose **Ask about this page**. Flesh reuses the same copy without another visit. It keeps up to eight pages in process memory for up to ten minutes, with up to 18,000 characters per page. Blood selects up to 4,800 characters for each model request. The page is the only source. Check the original before relying on an answer.
- **Keep it.** Choose **Save to Vault** to review the text, source URL and read time. You can edit or discard it before saving. Saving a displayed excerpt keeps only that excerpt.

The reader accepts one public HTTPS hostname with IPv4 access and a direct UTF-8 HTML response of up to 2 MiB. Leave out query strings, private addresses and custom ports. Redirects, scripts, sign-ins and downloads are disabled. Script-heavy pages may be incomplete. See the [security notes](SECURITY.md).

The build downloads the pinned [Blood Browser 0.1.12 Linux x64 archive](https://github.com/context-dot-dev/blood-browser/releases/tag/v0.1.12) from GitHub if needed. It verifies the archive and executable before installation under `.build/`. No binaries ship in this checkout. `./flesh doctor` runs a local rendering check. Use `./flesh browser install` to retry setup without rebuilding Blood. To supply an offline copy, set `FLESH_BROWSER_ARCHIVE` to the downloaded `blood-browser-linux-x64.gz`. To skip installation and disable page reads, export `FLESH_BROWSER=off` before building and running Flesh.

## Choose a model

| Mode | How it works |
| --- | --- |
| **No model** | The default with no configuration. Tasks, search and comparisons work offline. General questions search your records. Direct requests to read a page contact that site. |
| **Local** | Start a trusted server with a model installed. Open **Settings**, choose Ollama on port 11434 or llama.cpp on 8080, then choose a writer and optionally a router. The selection lasts for this process. |
| **ChatGPT** | Run `./flesh` and open **Settings → Sign in with ChatGPT**. Review the permission request on OpenAI's page. Choose a model available to your account. Review each prompt and choose **Send once** or **Discard**. |

With a model selected, try `/ask When is the return ferry?`, `/decide Train or car for the island trip?` or `/draft A short invitation to the trip`.

**Control what the model sees.** Open a note and choose **Ask about this** to send a passage from just that entry with the question. Alternatively, **Use matches** supplies up to four relevant excerpts, each up to 900 characters. **Last answer** lets you include up to 3,600 characters from the preceding response. Check the original sources before relying on an answer.

### Local settings

For two already running OpenAI-compatible servers, substitute your installed model names for `writer` and `judge`.

```sh
FLESH_LOCAL_MODEL=writer FLESH_LOCAL_PORT=8080 \
FLESH_DECISION_MODEL=judge FLESH_DECISION_PORT=18081 ./flesh
```

The optional router sees the current question and can suggest one of five intents. Blood decides which path to take. Omit both `FLESH_DECISION_*` settings to use a writer alone. A configured writer starts the dashboard in Local mode. The server on that port can read the request and may forward it. Check its logging and network settings, including [Ollama's local-only option](https://docs.ollama.com/faq).

### ChatGPT plan access

The [OpenAI sign-in flow for local open-source apps](https://developers.openai.com/siwc/token-sharing-open-source) has separate permissions for identity and plan usage. Access depends on your plan, workspace policy and current limits. Requests can use plan allowances or credits. [Check usage](https://chatgpt.com/settings/usage) before retrying an interrupted request.

Flesh uses the browser flow without reading API keys or existing CLI logins. It keeps provider tokens in process memory. Use **Sign out** before exiting to request revocation. Registration identifiers and account labels persist locally. Tests simulate the provider with signed fixtures. Live account eligibility and billing remain unverified.

## Everyday use

- **Review** holds proposed changes for up to 15 minutes. Closing the dialog leaves the proposal pending. Expired preferences stay visible for inspection and deletion but leave search and model context.
- **Vault** imports a copy of a UTF-8 Markdown file. Forgetting a note leaves your original file, previous exports and backups untouched.
- **Ctrl+K** or **⌘K** focuses the prompt. **Shift+Enter** adds a line. **Escape** closes a dialog or stops a running answer.
- English capture commands and literal search have limits. Use **Add** for structured fields. The daybook holds up to 500 records. Due dates appear when you open or refresh it. Flesh has no background notifications, message delivery or shell tool.

Your profile lives in `~/.local/share/flesh`. To change it, set `FLESH_HOME` to an absolute, private directory outside the checkout. The server binds to `127.0.0.1` on a random port. Set `FLESH_PORT` only if you need a fixed unprivileged port. See the [security notes](SECURITY.md) before using personal data.

### Terminal

```sh
./flesh help
./flesh today
./flesh browse https://bloodbrowser.context.dev/
./flesh browse --local https://bloodbrowser.context.dev/ 'What language is the browser written in?'
./flesh ask -
./flesh reviews
./flesh approve ID DIGEST
./flesh discard ID DIGEST
./flesh ask --local --context -
./flesh ask --local --source ID VERSION -
```

Use `-` to enter private text on standard input. Commands return JSON. Substitute a proposal's ID and digest for **one** approval or discard. For a selected source, use the record ID and version from a search result. CLI model use requires `--local` and a configured writer. ChatGPT requires the dashboard.

## Blood on Linux x86-64

Use the [0.0.23 release](https://github.com/anomalyco/blood/releases/tag/v0.0.23) with its standard library. Run the following in a fresh shell and keep it open for the build. The compiler stays outside the checkout.

```sh
toolchain=$(mktemp -d)
(
  set -eu
  cd "$toolchain"
  archive=blood-0.0.23-linux-x86_64.tar.gz
  curl -fL "https://github.com/anomalyco/blood/releases/download/v0.0.23/$archive" -o "$archive"
  echo "22bc7b4896607dfc0d69dab91db54416b94367b81646e77d12054f682866ec9a  $archive" | sha256sum -c -
  tar -xzf "$archive"
) && export BLOOD="$toolchain/blood"
```

After `./flesh build`, you can run Flesh without the compiler. Rebuild whenever the engine changes. Use `./flesh doctor` to check the native build and sandbox. The only npm dependency, `jose`, is optional for offline and local use and required for ChatGPT and the test suite.

[Contributing and tests](CONTRIBUTING.md) · [Report a vulnerability](SECURITY.md) · [MIT license](LICENSE) · [Third-party notices](THIRD_PARTY_NOTICES.md)
