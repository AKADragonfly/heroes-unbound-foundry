# Working on the Heroes Unbound! Foundry system

## Before changing anything
- Pull the latest `main` first. More than one thread works on this repository.
- If you're in Aldo's Foundry VTT Project, read the Project doc `claude/vtt-code-cleanup-notes.md`. It lists the duplicated code still to merge and what was considered and turned down.
- Propose a plan and get Aldo's go-ahead before building.

## While working
- Run `node --test tests/rules.test.mjs` after any change to `heroes-unbound-d10.mjs`. When a rule changes, update its test in the same build.
- Merge duplicated code only in a section already being changed for another reason. Cleanup must not change how sheets look, how rolls work, or saved character data. Say what was merged in the build summary, and cross it off the Project doc.
- Keep all the system's JavaScript in the one `.mjs` file. The Character Studio (a separate repository) is built by reading that file, so splitting it breaks the Studio.
- Escape typed text before drawing it as HTML (`huEsc`, `_inlineMarkdown`).
- Don't rename the system id `heroes-unbound-d10`, the actor types or the download file: existing worlds depend on them.

## Releasing
- Raise the version in `system.json` for every build, and add a line to the README.
- Leave `CLAUDE.md`, `tests/` and any `desktop.ini` out of the zips.
- Make two zips: `heroes-unbound-d10.zip` (files at the top level, exact name, for the GitHub release) and `heroes-unbound-d10-vX.Y.Z-folder.zip` (for records).
- Aldo publishes the GitHub release himself, tagged `vX.Y.Z`, with `heroes-unbound-d10.zip` attached. Remind him to do that before updating on The Forge.
- Rebuild the Character Studio to match when the system's code, templates, styles or fonts change.
