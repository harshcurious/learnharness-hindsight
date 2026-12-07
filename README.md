# Hindsight memory for LearnHarness

A community plugin for [LearnHarness](https://github.com/amosblomqvist/learnharness) that gives its tutor agents long-term memory about the learner, backed by a [Hindsight](https://github.com/vectorize-io/hindsight) server.

- **Tools for the tutor:** the prober, teacher and practice agents get three tools:
  - `hindsight_recall` searches stored memories for a query. It's fast and does no synthesis.
  - `hindsight_reflect` returns a synthesized answer drawn from all of the learner's history. It's slower.
  - `hindsight_retain` saves a durable fact about the learner (a goal, preference, persistent misconception or demonstrated mastery).
- **Instructions:** the tutors are told to recall memory at the start of a session and whenever the learner's history matters. They are also told to treat memory as a hint and keep probing rather than assume mastery.
- **Auto-retain:** after each turn, the session transcript is saved to Hindsight as one document per chat (`learnharness:<chatId>`). Each save replaces the previous copy. The transcript contains:
  - learner text and tutor text (including `send_to_user` messages);
  - question and answer tool calls with their results: `quiz`, `probe`, `ask_user_question`, `explain`, `recall`, `problem`, `conclude`, and plugin question types.

  Thinking, images, other tools and side questions are not saved.

All sessions share one bank per learner (default `learnharness`).

> **Why tools instead of automatic recall?** LearnHarness plugins can add instructions and tools, but there is no async hook that runs before a turn and sees the learner's incoming message. So the tutor decides when to recall, prompted by the plugin's instructions.

## Requirements

- LearnHarness **0.7.0** or later.
- A running Hindsight server, self-hosted or cloud. Its API URL, plus a bearer token if it requires one.

## Install

Plugins are trusted local code. Read the source before installing.

1. In LearnHarness, open **Settings → Community plugins** and copy the plugins directory path.
2. Clone this repo into `<plugins-directory>/hindsight-memory`. The folder name must be the plugin id, not the repo name.
3. Build it:

   ```sh
   git clone https://github.com/harshcurious/learnharness-hindsight.git "<plugins-directory>/hindsight-memory"
   cd "<plugins-directory>/hindsight-memory"
   npm ci
   npm run build
   ```

4. Click **Refresh** in Community plugins, then enable **Hindsight memory**.
5. Open the plugin's settings and set the **API URL**. Memory stays off (no tools, no network calls) until you do.

To update, `git pull && npm run build`, then restart LearnHarness. The build replaces only `dist/` and keeps your `data/` folder.

## Settings

| Setting | Default | Notes |
| --- | --- | --- |
| API URL | *(empty)* | Base URL of the Hindsight server, e.g. `https://hindsight.example.com`. Empty turns the plugin off. |
| API token | *(empty)* | Optional bearer token, stored **in plain text** in `data/settings.json` (file mode 0600). |
| Bank id | `learnharness` | The memory bank shared by all your sessions. |
| Auto-retain sessions | on | Save each session's transcript after every turn. |
| Recall budget | mid | `budget` sent to recall. |
| Recall max tokens | 2048 | `max_tokens` sent to recall (256–8192). |
| Reflect budget | low | `budget` sent to reflect. |

## What gets sent to Hindsight

All requests go to `{API URL}/v1/default/banks/{bank id}/…`:

| When | Endpoint | Body |
| --- | --- | --- |
| `hindsight_recall` | `POST /memories/recall` | `{query, budget, max_tokens}` |
| `hindsight_reflect` | `POST /reflect` | `{query, budget}` |
| `hindsight_retain` | `POST /memories` | one item, `document_id: learnharness-note:<uuid>`, tags `source:learnharness`, `kind:note` |
| After each settled turn | `POST /memories` | one item, `document_id: learnharness:<chatId>`, context `LearnHarness <teaching\|practice> session: <title>`, tags `source:learnharness`, `kind:teaching\|practice`, `async: true` |

A transcript is only re-sent when it has changed. The plugin keeps a hash per chat in `data/retained.json` to check this. If a save fails, it's logged to the LearnHarness server console and retried after the next turn.

## Limitations

- **Recall depends on the model.** It isn't injected automatically, so a tutor that ignores the instructions won't use memory.
- **Side questions** don't get plugin tools in LearnHarness and aren't retained.
- **Plugin problem types** aren't tagged in the saved record, so their tool calls aren't kept in the transcript. The learner's practice work is still captured, because it arrives as learner messages.
- **No session-end event.** Retains happen per settled turn.

## Development

```sh
npm ci
npm test         # node:test with fake host context and fake fetch
npm run build    # writes dist/ (manifest.json, main.js, backend.cjs)
```

Typechecking needs the LearnHarness plugin API types in `.sdk/`, which is gitignored. Generate them from a LearnHarness checkout that has its dependencies installed, or copy them from the downloaded authoring skill:

```sh
npm run sdk -- /path/to/learnharness            # runs its scripts/build-plugin-types.mjs
npm run sdk -- /path/to/learnharness-plugins/types
npm run typecheck
```

The plugin has no runtime dependencies. The backend uses Node's global `fetch`, and the tool parameters are plain JSON Schema.

## License

MIT
