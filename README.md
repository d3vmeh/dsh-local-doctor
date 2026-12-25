# dsh-local-doctor

Reads your [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (dsh) sessions and shows where the time went on local models, and which setting to change. You can run it from a terminal or as `/local-doctor` in dsh.

When a session is slow, it can be hard to tell why. For example, in one of my sessions dsh compacted the conversation before 61 of 74 steps, and almost half of those attempts failed. That took 11 minutes, more than the 8 minutes spent waiting for replies. All of this is in the session logs, so I made a tool that reads them.

## In a terminal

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

You can also use `--days 90` to look further back, or `--json` if you want to use the result in a script. It needs Node 22.15 or newer (Node 23 only from 23.8). dsh doesn't need to be running, and you don't have to install anything into it. If your dsh files are not in `~/.dsh`, set `DSH_HOME`.

## In dsh

If you install it as a plugin, you can type `/local-doctor` in a chat to check that session. This also works in the desktop app.

```
dsh plugin --profile web add dsh-local-doctor
```

In the desktop app, install `dsh-local-doctor` from the Plugins page instead. Restart dsh after installing.

- `/local-doctor` checks the session you're in.
- `/local-doctor all` shows the last 30 days, like the terminal command.
- `/local-doctor all 90` looks further back.

dsh first shows only one line with the problems it found. Click that line to see the whole report. The model doesn't see the report, so it doesn't use any tokens. If something is still running, that line also tells you what dsh is waiting for and how long it has taken so far.

## What it looks for

- Compaction that runs before three or more steps in a row, which usually means it isn't freeing enough space.
- Requests that timed out, including the ones dsh retried. dsh, Node and the model server can each end a request, and the fix is different for each.
- Replies that were cut off by the output limit. Sometimes the model really used all of `maxTokens`, and sometimes dsh sent a lower limit than it should have.

Other failed turns are only counted by their error code.

The advice is based on your logs and your current settings, so it can be wrong if the cause is somewhere else, like a limit in your model server. Some of it also points to my own plugins ([dsh-context-budget](https://github.com/d3vmeh/dsh-context-budget), [dsh-fetch-timeouts](https://github.com/d3vmeh/dsh-fetch-timeouts) and [dsh-output-room](https://github.com/d3vmeh/dsh-output-room)), and it says so when it does.

## What it reads

It reads the session logs and settings in your dsh folder. It doesn't change any files or use the network.

The report has model names, session ids, times, token counts and error codes. It doesn't include your messages, file paths or the text of error messages, so you can paste it into a discussion if you need help. In dsh, the output of a command is saved in that session's log. By default, newer versions of dsh send that log along when you use DeepSeek's official API (you can turn that off in Settings). So after `/local-doctor all`, the log also has the model names and session ids of your other sessions.

Sessions stored in SQLite (an option in dsh 0.3) are only covered by `/local-doctor` inside that session. The terminal command and `/local-doctor all` can't read them yet.

This is an unofficial plugin and is not affiliated with DeepSeek.

## License

MIT
