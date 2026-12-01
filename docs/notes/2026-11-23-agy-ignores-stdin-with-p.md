# Note for the next agent: agy ignores stdin when `-p` is given (agy-foreman is not affected, but there is an option)

Found while wiring agy into another project (Shortarr, a Linux container, agy 1.5.15). I checked agy-foreman's source by reading it only. I did not run agy-foreman live. Nothing here has been changed in this repo.

## What was found

Since agy 1.1.1 the changelog says agy is "no longer reading stdin when a prompt is provided via a flag". With `-p`, agy receives only the `-p` text. Piped or redirected stdin is dropped, so the model never sees it.

Measured on agy 1.5.15 (Linux container and Windows):

- `echo "The secret word is PINEAPPLE." | agy -p="What is the secret word given on stdin?" --output-format json` times out. The transcript under `~/.gemini/antigravity-cli/brain/<conversation>/.system_generated/logs/transcript.jsonl` shows the user request holds only the `-p` text. The model then explores its machine with `run_command` and `read_file` looking for the "stdin", step after step.
- With a long input it can end as `status: SUCCESS` with an empty `response`. That looks like success and is not.
- The same behaviour is reported upstream: https://github.com/nexu-io/open-design/issues/8813 and the fix in https://github.com/nexu-io/open-design/pull/8594.

## Is agy-foreman affected?

No. `src/agy/run.ts` passes the prompt on argv (`-p <prompt>`), closes stdin straight away (`child.stdin?.end()`) and reads `--output-format stream-json` from stdout. It never relies on stdin as input.

Two related points:

- `MAX_PROMPT_CHARS = 8000` in `src/agy/run.ts` exists because argv is size-limited, and the error says "put the brief in a file". That works only because the agent reads the file with its own file tools. It is the agent-loop route, which is slower and less predictable than a plain one-shot reply.
- Do not "fix" a large brief by piping it on stdin next to `-p`. It will be silently ignored.

## The alternative that works (verified on agy 1.5.15, Linux)

Drop `-p` and send the prompt on stdin as one NDJSON frame:

```
agy --input-format stream-json --output-format stream-json [--json-schema <schema>] [other flags]
stdin: {"event":"user","message":{"content":"<prompt>"}}\n
```

Then close stdin. The frame has no `type` or `role` field. Needs agy 1.1.15 or newer.

What I saw in a real run:

- The stdout events are `init`, `step_update` (with `step_type` `user_input`, `agent_response` or `tool`) and a final `{"event":"result","result":{...}}`.
- `result` has `status`, `response`, `conversation_id`, `duration_seconds`, `num_turns`, `usage`, `json_schema` and, when `--json-schema` is given, `structured_output` (already a parsed object).
- An 85 KB prompt with a small schema finished in 59 s with `status: SUCCESS`, no tool steps, and a schema-valid `structured_output`.
- Failure shapes reported upstream, not seen by me: signed out gives exit 1 and stderr "authentication required"; quota gives exit 3 and a result with `status: "ERROR"` and an `error` that starts `Individual quota reached.`

If agy-foreman ever wants prompts above 8000 characters without the "read this file" detour, this is the route. I did not test it together with `--model`, `--conversation`, `--mode`, `--add-dir` or `--print-timeout`. Test those combinations before relying on it.

## Other things seen on 1.5.15 that may matter here

- agy-foreman's notes say it was tested against agy 1.4.x (CHANGELOG mentions 1.4.11). 1.5.15 behaves the same for the `-p` plus stream-json output path in my runs, but I did not run foreman's live test suite against it.
- Headless Linux needs no keyring. After `agy` sign-in the credentials were plain files under `$HOME/.config/antigravity` and `$HOME/.gemini/antigravity-cli`. Set `HOME` to a persistent folder in a container.
- In `-p` mode a tool call that needs a permission headless mode cannot ask for is auto-denied, and upstream reports the result as empty stdout with exit 0 ("jetski: no output produced"). If a job returns an empty `response` with `status: SUCCESS`, treat it as a failure, not an empty answer.

## Suggested follow-up for this repo

- Add a live check (the `vitest.live.config.ts` suite) for "empty response with SUCCESS is not a success" on 1.5.x.
- Optional: an `--input-format stream-json` run mode for long briefs, guarded to agy 1.1.15 or newer.
