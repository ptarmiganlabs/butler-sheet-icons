# The downloads for Windows, macOS and Linux now include the licence texts

Applies to the zip files on the [releases page](https://github.com/ptarmiganlabs/butler-sheet-icons/releases). The Docker image has its own licence information, and nothing changes there.

## What is in a download

Each zip file holds two files:

| File                                                                    | What it is                                                                          |
| ----------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| `butler-sheet-icons.exe` (Windows), `butler-sheet-icons` (macOS, Linux) | The program                                                                         |
| `THIRD-PARTY-NOTICES.txt`                                               | The licences of Butler Sheet Icons and of the open-source software it is built with |

In the macOS zip file, both are in a folder called `butler-sheet-icons`. In the other two, they are at the top.

Earlier versions had only the program in the zip file.

## What the text file is for

Butler Sheet Icons is free and open source, under the MIT licence. It is built with other open-source software: Node.js, and close to 200 smaller packages. Most of those licences ask for their text to come along with every copy of the software. That is what the file does.

It is also useful if your organisation reviews the software it installs:

- The list at the top names every package, with its version and its licence.
- The full text of each licence follows below the list.
- The file is made together with the program, so it describes exactly the version you downloaded.

You can open it in any text editor, such as Notepad.

The browser that Butler Sheet Icons uses to take the pictures is not in the download, so it is not in the list either.

## What you need to do

Nothing. The program does not read the file, and works without it.

If you have a script that unpacks the zip file, there is now one more file in it. The program has the same name and the same place as before.

If you pass the program on to somebody else, pass the text file on with it.

<!--
For whoever publishes this:
- It belongs on the page "Installation" (docs/guide/installation.md), under "Stand-alone Binaries", with "Requires BSI <version of the release>".
- The same page still names two macOS zip files. There is one now, for Apple Silicon: `butler-sheet-icons-<version>-macos-arm64.zip`.
- The page "Docker" describes the licences in the image, under "What is inside the image". A link from one to the other helps those who review licences.
- Check the contents of all three zip files of the release before publishing.
-->
