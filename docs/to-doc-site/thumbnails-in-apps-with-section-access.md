# Thumbnails in apps with section access

**Status:** pending publication
**Suggested target pages:** a new page, `/guide/concepts/section-access`, with links to it from `/guide/configuration/qseow`, `/guide/configuration/qlik-sense-cloud` and `/guide/concepts/sheet-exclusion`. The publisher notes below have the details.
**Version gate:** all versions work this way, except for one thing: on Qlik Sense Cloud, an excluded sheet keeps its thumbnail only from the next release on (see `qlik-cloud-sheets-keep-their-thumbnails.md`). So publish this page with that release. Do not copy a version number from this draft.

<!--
PUBLISHER NOTES

First half of issue #1105. The second half, telling which apps use section access, is not built. When
it is, the sentence "Butler Sheet Icons can't tell whether an app uses section access" has to change.

1. New page /guide/concepts/section-access. In the sidebar (docs/.vitepress/config.js) it goes under
   "Core Concepts", right after "Sheet Exclusion", as "Section Access".
2. /guide/configuration/qseow:
   - Section access is mentioned twice, under "Which account the thumbnails are rendered as" and
     under "Signing in without a password". Link both to the new page.
   - "Content Library Setup": one sentence saying that everybody who may read the library may open
     all the pictures in it, with a link to #content-library on the new page.
3. /guide/configuration/qlik-sense-cloud, "Login Credentials": one sentence saying that the
   thumbnails show the data of the user who signs in, with a link.
4. /guide/concepts/sheet-exclusion, "Why exclude sheets?": a bullet about sheets with data that not
   everybody may see, in apps with section access, with a link.

Where it comes from: what Butler Sheet Icons does was checked with the program itself against a
stand-in server. Who can open an app with section access, and who can read a content library, is
from Qlik's help: "Managing data security with Section Access" and "Security rules included in Qlik
Sense" (the rules "Content library content" and "Default content library"). It has not been tried
with an app that has section access on a real server.
-->

---

**Applies to:** `create-sheet-thumbnails`, on both client-managed Qlik Sense (QSEoW) and Qlik Sense Cloud.

## Summary

Butler Sheet Icons opens each sheet as one user, takes a picture of it, and makes that picture the sheet's thumbnail. Everybody who opens the app sees the same picture.

In an app that uses **section access**, each user may only see their own part of the data. A thumbnail doesn't follow those rules. It shows what the one user saw, so it can show figures to people who aren't allowed to see them on the sheet itself.

Qlik Sense's own snapshots work the same way: a snapshot shows the data of [the user who took it](https://help.qlik.com/en-US/sense/May2026/Subsystems/Hub/Content/Sense_Hub/Scripting/Security/manage-security-with-section-access.htm).

So in such an app, **the account that makes the thumbnails decides what everybody gets to see in them.**

## Whose data the thumbnails show

They show what the user in the browser sees:

| Platform and sign-in                                          | The thumbnails show the data of                                                                                                        |
| ------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| Client-managed, with a login page or `--login-method session` | The user given by `--logonuserdir` and `--logonuserid`                                                                                 |
| Client-managed, with `--skip-login`                           | The account that the virtual proxy signs the browser in as, usually the Windows account that runs Butler Sheet Icons. The log names it |
| Qlik Sense Cloud, with a login page                           | The user given by `--logonuserid`                                                                                                      |
| Qlik Sense Cloud, with `--skip-login`                         | The user who is already signed in to Qlik Sense Cloud in the browser                                                                   |

The API user (`--apiuserdir` and `--apiuserid`) and the owner of the API key (`--apikey`) make no difference to the pictures. Butler Sheet Icons uses them to read and change the app.

## What to do about it

Butler Sheet Icons can't tell whether an app uses section access, so it doesn't warn you. An app uses it when its load script has a `Section Access` part, in the script itself or in a file that the script includes.

For each such app, choose one of these:

- **Use an account that sees only what everybody may see.** Ask the app's developer to give the account a row of its own in the section access table. Fields that are hidden from some users (`OMIT`) must be hidden from this account too. The value in the row has to exist in the data: when it matches nothing, Qlik Sense doesn't open the app for an account with `USER` access.
- **Exclude the sheets with restricted data**, with `--exclude-sheet-tag`, `--exclude-sheet-title`, `--exclude-sheet-number` or `--exclude-sheet-status`. See [Sheet Exclusion](/guide/concepts/sheet-exclusion).
- **Leave out the whole app** when all its sheets have restricted data.

A run signs in as the same user for all its apps. If only some of your apps need a special account, give them a run of their own. With [`--login-method session`](/guide/configuration/qseow#login-method-session), the account needs no password:

::: code-group

```powershell [PowerShell]
butler-sheet-icons qseow create-sheet-thumbnails `
  --host qlik.example.com `
  --appid 4d1b26e6-8e0e-47c5-8b9e-4d2a8a2c0e3f `
  --apiuserdir INTERNAL `
  --apiuserid sa_api `
  --login-method session `
  --logonuserdir ACME `
  --logonuserid svc_open_data `
  --contentlibrary "Sales thumbnails"
```

```bash [Bash]
butler-sheet-icons qseow create-sheet-thumbnails \
  --host qlik.example.com \
  --appid 4d1b26e6-8e0e-47c5-8b9e-4d2a8a2c0e3f \
  --apiuserdir INTERNAL \
  --apiuserid sa_api \
  --login-method session \
  --logonuserdir ACME \
  --logonuserid svc_open_data \
  --contentlibrary "Sales thumbnails"
```

:::

The example also uses a content library of its own. [Who can open the pictures](#content-library) says why.

## Section access has to let in two accounts

Butler Sheet Icons opens the app as two accounts, and Qlik Sense refuses to open it for an account that isn't in the section access table:

- **The user in the browser**, see [Whose data the thumbnails show](#whose-data-the-thumbnails-show).
- **The API user** on client-managed Qlik Sense, for example `INTERNAL\sa_api`, or **the owner of the API key** on Qlik Sense Cloud. This account may see all data, because what it sees never ends up in a thumbnail.

When one of them is refused, the run reports the app as failed and goes on with the next one. The log then usually says `Access denied` or `Access is denied`. See [`Qlik Sense showed an error message instead of the app`](/guide/troubleshooting#sense-error-message).

## Thumbnails from earlier runs

A new account or a new exclusion doesn't clean up after earlier runs:

- An excluded sheet keeps the thumbnail it has.
- On client-managed Qlik Sense, the picture of a sheet that is no longer captured stays in the content library.
- On Qlik Sense Cloud, the pictures that a run replaces stay in the app until the next run.

To start over with an app:

1. **Remove its thumbnails** with `butler-sheet-icons qseow remove-sheet-icons` or `butler-sheet-icons qscloud remove-sheet-icons`. This clears every sheet in the app. On Qlik Sense Cloud it also deletes the pictures.
2. **On client-managed Qlik Sense, delete the pictures as well.** In the QMC, open **Content libraries**, edit the library, and choose **Contents** under **Associated items**. Select the app's pictures and click **Delete**. Their names start with `thumbnail-`, followed by the app's id.
3. **Make new thumbnails**, with the right account or with the sheets excluded.

## Who can open the pictures {#content-library}

On client-managed Qlik Sense, the pictures are files in a content library, the one that you name with `--contentlibrary`. A content library has security rules of its own, and they have nothing to do with the app's. **Everybody who may read the library may open all the pictures in it, also those from apps that they can't open.**

So let only the people who may open the apps read the library. If those aren't the same people for all your apps, use a separate library for the apps with restricted data, as in the example above. Don't use Qlik Sense's own library, called `Default`, for them: normally, every user can read it.

On Qlik Sense Cloud, the pictures are stored in the app itself.

On both platforms, the computer that runs Butler Sheet Icons keeps the pictures too, in the folder given by `--imagedir`.
