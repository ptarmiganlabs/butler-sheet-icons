<!--
DRAFT — not yet published.

Covers issue #1258: `--stop-on-stdin`, a way for a program that starts Butler Sheet Icons to stop
the run cleanly on every platform, Windows included.

PUBLISHER NOTES, in this order:

1. TARGET PAGE: `guide/concepts/interrupting-a-run.md`. Add the section below, "Stopping a run
   from another program", after "How long it takes". Then make the three small changes listed at
   the end of this file to the same page.

2. OPTION TABLES: the four run commands (`qseow create-sheet-thumbnails`, `qseow
   remove-sheet-icons`, `qscloud create-sheet-thumbnails`, `qscloud remove-sheet-icons`) gain
   `--stop-on-stdin`. Regenerate their tables with `npm run docs:cli-tables`; do not type the rows.

3. PUBLISH WITH `exit-codes-and-json-run-report.md`, which this change also updated (its `143`
   row, and the `source` in the report's `interrupted` field). Both describe 6.0.0.

4. VERSION GATE: requires Butler Sheet Icons 6.0.0. Re-read the open release-please PR title at
   publish time rather than trusting that number.

5. WHAT WAS RUN, AND WHAT WAS NOT. Every example below was run against Butler Sheet Icons with its
   Qlik Sense calls replaced by the test fakes, on macOS: the Python `Popen` parent, the PowerShell
   parent (PowerShell 7 on macOS, not Windows PowerShell on Windows), the Node.js parent and the
   shell line. Each exited 143, and the report said standard input. The `subprocess.run()` trap was
   run too: the run stopped at once. CI runs the same end-to-end tests on Windows, Linux and macOS.
   Not run yet: the Windows release binary against a real server (planned before 6.0.0 ships), and
   Docker with `-i`, which is stated from Docker's documented behaviour.
-->

# Stopping a run from another program

> **Target page:** `guide/concepts/interrupting-a-run.md`: a new section after **How long it takes**, and the small changes at the end of this file.
>
> **Requires Butler Sheet Icons 6.0.0 or later.**

---

## Stopping a run from another program {#stop-on-stdin}

Ctrl-C covers a person at a terminal, and `docker stop` covers a container. The third case is a program that starts Butler Sheet Icons itself, such as a script, a scheduler or a service, and later needs to stop the run.

On Linux and macOS that program can send SIGTERM. On Windows it cannot: one program has no way to send another a Ctrl-C or a SIGTERM there, and the usual way to end a process kills Butler Sheet Icons on the spot. There is then no summary and no report, and the browser is left behind.

`--stop-on-stdin` gives that program a way that works on every platform. The run reads its standard input, and when the line `stop` arrives it stops exactly as it does on the first Ctrl-C. It stops as soon as it can, leaving the app it was on as interrupted, closes the browser, prints the summary of what it had done, writes the JSON report if one was asked for, and exits with `143`:

```
warn: Stop requested on standard input. Stopping the run and reporting what has already been done - write stop again to exit immediately.
```

What counts as a stop:

- **The line `stop`.** Upper or lower case, with or without spaces around it, and with a Windows line ending. Whatever your language's "write a line" produces, it works. Other lines are ignored, and the first of them gets a warning in the log.
- **A second `stop`** exits at once, like a second Ctrl-C.
- **Standard input closing before any `stop`.** This is how a run notices that the program that started it has gone: when that program ends or crashes, its end of the pipe closes with it. Without this, an orphaned run would carry on to the end with nobody left to read the result.

Standard input closing _after_ a `stop` changes nothing, and neither does it after Ctrl-C or SIGTERM. One request to stop gets one clean stop. This matters when a program and Butler Sheet Icons run in the same terminal: a Ctrl-C reaches both, and if the program dies of it first, its end of the pipe closes while the run is still stopping.

When a run ends by itself, it stops reading standard input. A program that keeps the pipe open to the end does not hold the run up, and closing the pipe after the run has finished does not change its exit code.

### Keep standard input open until you want to stop

Because a closed standard input counts as a stop, the program must start the run with standard input connected to a pipe it keeps open. It writes `stop` only when it wants the run to stop.

In Python:

```python
import subprocess

run = subprocess.Popen(
    [
        "butler-sheet-icons", "qseow", "create-sheet-thumbnails",
        # ... your usual options ...
        "--stop-on-stdin",
    ],
    stdin=subprocess.PIPE,
    text=True,
)

# Later, when the run has to stop:
run.stdin.write("stop\n")
run.stdin.flush()

exit_code = run.wait()  # 143 if it was stopped; 0, 1 or 2 if it finished first
```

::: warning Not `subprocess.run()`, and not `communicate()`
`subprocess.run(..., stdin=subprocess.PIPE)` and `Popen.communicate()` close standard input as soon as the run starts. With `--stop-on-stdin` that is a stop, and the run ends before it has done anything. Use `Popen` as above, and keep `run.stdin` open.
:::

In PowerShell:

```powershell
$psi = New-Object System.Diagnostics.ProcessStartInfo
$psi.FileName = 'butler-sheet-icons.exe'
$psi.Arguments = 'qseow create-sheet-thumbnails <your usual options> --stop-on-stdin'
$psi.UseShellExecute = $false
$psi.RedirectStandardInput = $true
$run = [System.Diagnostics.Process]::Start($psi)

# Later, when the run has to stop:
$run.StandardInput.WriteLine('stop')
$run.StandardInput.Flush()

$run.WaitForExit()
$run.ExitCode   # 143 if it was stopped
```

In Node.js:

```js
import { spawn } from 'node:child_process';

const run = spawn(
    'butler-sheet-icons',
    ['qseow', 'create-sheet-thumbnails', /* your usual options */ '--stop-on-stdin'],
    { stdio: ['pipe', 'inherit', 'inherit'] }
);

run.on('exit', (code) => console.log(`exit code ${code}`)); // 143 if it was stopped

// Later, when the run has to stop. Do not call run.stdin.end() before then.
run.stdin.write('stop\n');
```

To try it by hand from a Linux or macOS shell, send a `stop` after 20 seconds and keep the pipe open after it:

```bash
(sleep 20; echo stop; sleep 60) | butler-sheet-icons qseow create-sheet-thumbnails <your usual options> --stop-on-stdin
```

### If your program goes away

If your program crashes or is killed, its end of the pipe closes, and the run stops cleanly with `143`, as if it had written `stop`. You do not need the option for that to happen when your program reads the run's log through a pipe: when the log's reader goes away, the run stops the same clean way, and exits with `141`. It closes the browser and puts back any app owner it changed, and it ends a session it started with `--login-method session`. If your program holds both pipes, the run stops for whichever close it notices first. Standard input closing is noticed at once, but a closed log only when the run next writes a line. So the exit code can be either `143` or `141`. Treat both as "stopped because my program went away". With `--outputformat json`, the report says which of the two stopped it.

### Where it cannot be used

- **At a terminal.** Ctrl-C already works there, so the run refuses `--stop-on-stdin` with an error rather than read what you type.
- **With the wizard** (`-i`). The wizard reads its answers from standard input, so the run refuses the combination, and the wizard never offers the option.
- **In a run that nothing feeds.** A scheduled task or a cron job that starts Butler Sheet Icons directly has nothing connected to its standard input, so `--stop-on-stdin` stops it the moment it starts. Turn the option on only where a program of your own starts the run and holds the pipe.
- **In Docker, without `docker run -i`.** Without `-i`, the container's standard input is closed from the start, and the run stops at once. With `--outputformat json`, leave out `-t`, as the [JSON report page](/guide/advanced/json-run-report) explains.

All four run commands take the option, dry runs included: `create-sheet-thumbnails` and `remove-sheet-icons`, for both Qlik Sense Enterprise on Windows and Qlik Sense Cloud. Each has its own environment variable:

- `BSI_QSEOW_CST_STOP_ON_STDIN`
- `BSI_QSEOW_RSI_STOP_ON_STDIN`
- `BSI_QSCLOUD_CST_STOP_ON_STDIN`
- `BSI_QSCLOUD_RSI_STOP_ON_STDIN`

`true` turns it on. `false`, or leaving the variable unset, leaves it off. Take care with a `.env` file that scheduled runs read too: set to `true` there, it makes every one of those runs stop as soon as it starts.

### A stop while the run is starting up

A `stop` that arrives before the run starts on its first app, while it connects to Qlik Sense and chooses its apps, ends it at once with `143`, the same as a Ctrl-C at that point. There is no summary, because nothing has been done yet. With `--outputformat json`, the report is still written, and says the run was interrupted.

### In the JSON report

With `--outputformat json`, the report's `interrupted` field says what stopped the run. A `stop` on standard input:

```json
"interrupted": { "signal": null, "source": "stdin" }
```

A signal:

```json
"interrupted": { "signal": "SIGTERM", "source": "signal" }
```

The log closed by the program reading it:

```json
"interrupted": { "signal": null, "source": "output" }
```

---

## Changes elsewhere on the same page

1. **How long it takes.** In the list under "If shutdown somehow cannot finish, two things end it anyway", the first item becomes: "**Press Ctrl-C a second time**, or write a second `stop` if the run was started with `--stop-on-stdin`. It exits immediately."

2. **Exit codes, the table.** The `Stopped with SIGTERM` row becomes:

    | How the run ended                                      | Exit code |
    | ------------------------------------------------------ | --------- |
    | Stopped with SIGTERM, or with `stop` on standard input | `143`     |

3. **Exit codes, the `143` paragraph.** Add at its end: "A run stopped with [`--stop-on-stdin`](#stop-on-stdin) exits `143` too, so a program that stops runs gets the same answer on Windows as it gets from SIGTERM on Linux."

4. **Exit codes, the table.** Add a row after the SIGHUP row (issue #1275):

    | How the run ended                                     | Exit code |
    | ----------------------------------------------------- | --------- |
    | Stopped because the program reading its log closed it | `141`     |
