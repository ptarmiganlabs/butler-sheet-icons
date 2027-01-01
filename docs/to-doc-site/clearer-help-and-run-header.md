# Clearer texts in the help, in interactive mode and at the start of a run

> Applies to Butler Sheet Icons 6.4.0 and later.
>
> Suggested places:
>
> - The page about interactive mode: the section "Find it from the help".
> - Pages that show the start of a run: replace the frame, if it has `410 × 270` in it.
> - Pages that show the question about advanced options for client-managed Qlik Sense: the new wording.

No command, option or default has changed. Only what Butler Sheet Icons says is different.

## Find it from the help

Butler Sheet Icons can ask for what it needs, so that you don't have to write a long command line. The help now says so at the end.

After `butler-sheet-icons --help`, or `butler-sheet-icons` on its own:

```text
New to Butler Sheet Icons? To be asked for what is needed, instead of writing a
command line, run:

  butler-sheet-icons interactive
```

The commands that can ask their own questions say it too. For example, after `butler-sheet-icons qseow create-sheet-thumbnails --help`:

```text
To be asked for what is needed, instead of writing the whole command line, run:

  butler-sheet-icons qseow create-sheet-thumbnails -i
```

These are `qseow create-sheet-thumbnails`, `qscloud create-sheet-thumbnails`, `browser install` and `browser uninstall`.

## The question about advanced options

For client-managed Qlik Sense, interactive mode asks:

```text
? Configure advanced options (ports, TLS, virtual proxy, schema version, browser)?
```

Before, it said "certificates" here, although the certificate files had already been asked for. What it meant are the two options about the encrypted connection: `--secure`, whether the connection to the Qlik Sense engine is encrypted, and `--rejectUnauthorized`, whether a server certificate that can't be verified is refused. The question now calls them "TLS".

Answer yes also if your server uses a virtual proxy with a prefix. That is where `--prefix` is asked for.

## The frame at the start of a run

In a terminal, a run starts with a frame that has the version in it. Its border said `410 × 270`, with nothing to explain it. That number is gone:

```text
┌──────────────────────────────────────────────────┐
│                                                  │
│   BUTLER SHEET ICONS                     6.4.0   │
│   QSEoW sheet thumbnails                         │
│                                                  │
└──────────────────────────────────────────────────┘
```

It was not the size of the thumbnails. The real size is in the plan underneath, on the row `images`, as before.
