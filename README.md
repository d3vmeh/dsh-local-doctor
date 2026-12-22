# dsh-local-doctor

A command that reads your [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (dsh) session logs and shows where the time went on local models, and which setting to change.

When a session is slow, it can be hard to tell why. For example, in one of my sessions dsh compacted the conversation before 61 of 74 steps, and almost half of those attempts failed. That took 11 minutes, more than the 8 minutes spent waiting for replies. All of this is in the session logs, so I made a tool that reads them.

## Usage

```
npx dsh-local-doctor
```

This looks at the last 30 days and lists the biggest problems first:

```
Last 30 days: 37 sessions, 145 min waiting for the model, 43 min in tools, 33 min compacting

1. Compaction kept running: 27 min
   llamacpp/qwen4-35b: 139 attempts, 66 failed, up to 46 steps in a row
   Sessions: 3039a7f4 (Dec 5, 17 min), 9ea697de (Dec 5, 11 min)
   dsh compacted this model at about 81920 tokens (window 131072, maxTokens 32768, headroom
   16384 today). The system prompt, tools and recent messages may already fill most of that.
   The window is 262144 today, so dsh now compacts at about 209715 tokens. This may already
   be solved.
```

To see one session, add the start of its id:

```
npx dsh-local-doctor 9ea697de
```

You can also use `--days 90` to look further back, or `--json` if you want to use the result in a script. It needs Node 22.15 or newer. dsh doesn't need to be running. If your dsh files are not in `~/.dsh`, set `DSH_HOME`.

## What it looks for

- Compaction that runs before three or more steps in a row, which usually means it isn't freeing enough space.
- Requests that timed out, including the ones dsh retried. dsh, Node and the model server can each end a request, and the fix is different for each.
- Replies that were cut off by the output limit. Sometimes the model really used all of `maxTokens`, and sometimes dsh sent a lower limit than it should have.

Other failed turns are only counted by their error code.

The advice is based on your logs and your current settings, so it can be wrong if the cause is somewhere else, like a limit in your model server. Some of it also points to my own plugins ([dsh-context-budget](https://github.com/d3vmeh/dsh-context-budget), [dsh-fetch-timeouts](https://github.com/d3vmeh/dsh-fetch-timeouts) and [dsh-output-room](https://github.com/d3vmeh/dsh-output-room)), and it says so when it does.

## What it reads

It reads the session logs and settings in your dsh folder. It doesn't change any files or use the network.

The report has model names, session ids, times, token counts and error codes. It doesn't include your messages, file paths or the text of error messages, so you can paste it into a discussion if you need help.

It can't read sessions stored in SQLite yet, which is an option in dsh 0.3.

This is an unofficial tool and is not affiliated with DeepSeek.

## License

MIT
