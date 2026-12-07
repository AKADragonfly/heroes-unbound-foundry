# Heroes Unbound! — Foundry VTT System

A Foundry Virtual Tabletop system for **Heroes Unbound!**, a superhero tabletop RPG built on success-counting dice pools. Designed by Aldo J. Regalado.

## About Heroes Unbound!

Heroes Unbound! is a tabletop roleplaying game of superheroic action. Players build characters from a Creation Dice Pool, defining their heroes through Aptitudes, Resistances, Distinctions, Powers, Resources, and Situations.

Every roll counts successes: a 1 is no success, the highest face is two successes, and everything in between is one success. The game plays on D6 by default; D10 is available as an alternate (a GM-only world setting).

This Foundry VTT system provides interactive character sheets, automated dice rolling, creation-pool tracking, Panel initiative, and PDF-style character export.

## Features

### Actor Types

- **Hero** — Full character sheet with Aptitudes (Might, Dexterity, Intellect, Presence), Resistances (Fortitude, Reaction, Mind, Composure) with Fatigue tracking, Distinctions, Powers and Resources, Situations, Anchoring Statements, Lifting and Running, and XP / Advancement. Works for villains too, whose Creation Dice Pool equals their Situation total.
- **Solo / Group** — Streamlined sheet for the people, creatures, and vehicles that don't need a full build: a single rating plus Qualities.
- **Base of Operations** — Headquarters built from Resource Dice: Size, Material Strength, Security, Distinctions, Powers, and optional Sentience (Mind and Composure).
- **Super Vehicle** — Vehicle built from Resource Dice: Size (with per-session double rolls), Physical Defense, Security, Aptitudes, Resistances, Distinctions, and Powers, with optional Sentience.

### Dice Mechanics

- **Panel Initiative** — No dice, no stats. Choose between revealing the full Panel order at the start of each Page, or having the GM draw Panels one at a time. Includes holding a Panel and Seize the Panel for Super Speed.
- **Attack Rolls** — Dice pool with Modifiers and Double Roll, plus Knockback detection.
- **Defense Rolls** — Dice pool vs. the incoming Attack Count, with automatic consequences (Basic through Ultimate) and the knockout when an attack beats the defense by 5 or more.
- **Action Rolls** — Dice pool vs. a Target Number with automatic Success Levels (Basic through Ultimate), plus presets for Push the Limits, Resist Knockback, Rally, Assist Others, and Healing / Regeneration / Recharge.
- **0D and Fractional Dice** — A 0D Attribute can't be rolled. When a Modifier drops a higher pool to 0D or below, the system rolls the single fractional die.
- **Double Rolls** — Available on all roll types.

### Character Sheets

- Comic book–inspired, PDF-style layout
- Drag-and-drop item reordering
- Quick rolls from Aptitude, Resistance, and Power rows
- Creation Dice Pool and Advancement ledgers that show when a build balances
- Collapsible Notes section

### Export to PDF

- One-click "Export to PDF" button on every actor sheet
- Print-optimized layout that hides interactive elements

### Visual Themes

Ten visual themes: Bronze Age *(default)*, Golden Age, Silver Age, Modern Age, Prestige, Chromium, Widescreen, Painted, Noir, and a Custom theme you color yourself. Each sheet can carry its own theme, and each player can choose **Always Use My Theme** to see every sheet in their own pick.

## Installation

### Recommended: Foundry VTT Setup Screen

Use the System Browser on the Setup Screen to find **Heroes Unbound** and click "Install." Once installed, create a World using the Heroes Unbound game system.

### Manifest URL

1. Copy the manifest URL
2. In Foundry's Setup Screen, paste the URL into the Manifest Input field and click Install
3. Once installed, create a World using the Heroes Unbound game system

### Manual (ZIP)

1. Download the latest release ZIP
2. Extract to your `FoundryData/Data/systems` directory
3. Once installed, create a World using the Heroes Unbound game system

## System Requirements

- Foundry VTT Version 13 or 14 (verified on Version 14)

## Recommended Settings

- **Color Theme:** Select a visual theme in System Settings to match your campaign's tone (default: Bronze Age)
- **Die Size:** D6 by default; the GM can switch the world to D10
- **Recommended Module:** [Dice So Nice!](https://foundryvtt.com/packages/dice-so-nice/) for 3D dice animations

## Content

This system provides the character sheet framework and dice mechanics. A copy of the **Heroes Unbound** game manual is required to play. No game content (characters, adventures, etc.) is included in the base system.

## File Structure

```
heroes-unbound-d10/
├── system.json                          System metadata and compatibility
├── template.json                        Data models for Actors and Items
├── heroes-unbound-d10.mjs              Core system logic and sheet classes
├── styles/
│   └── heroes-unbound-d10.css          All styling (sheets, chat, print, themes)
├── templates/
│   └── sheets/
│       ├── actor/
│       │   ├── hero-sheet.hbs           Hero / villain sheet
│       │   ├── base-sheet.hbs           Base of Operations sheet
│       │   ├── vehicle-sheet.hbs        Vehicle sheet
│       │   └── crowd-sheet.hbs          Solo / Group sheet
│       └── item/
│           ├── power-sheet.hbs          Power item editor
│           ├── situation-sheet.hbs      Situation item editor
│           ├── specialization-sheet.hbs Distinction item editor
│           └── qual-sheet.hbs           Quality item editor
└── languages/
    └── en.json                          English localization
```

## Troubleshooting

Open the browser console with `F12` and filter by `Heroes Unbound` to see system-specific messages.

## Credits

- **Game Design:** Aldo J. Regalado
- **Foundry VTT System:** Aldo J. Regalado, with development assistance from Claude AI (Anthropic)

### Acknowledgments

- Thanks to [Forien](https://github.com/Forien) for building the original Foundry VTT sheet architecture that served as the foundation for this system
- Thanks to moo-man for QoL functions from the [Warhammer Library](https://github.com/moo-man)

### Design Heritage

Heroes Unbound! is an original tabletop RPG that evolved from ideas explored in Champions Now and Supers! Revised. While those games informed early design decisions, Heroes Unbound! has developed into its own distinct system with unique mechanics, terminology, and design philosophy.

## License

The Heroes Unbound Foundry VTT system code is licensed under the [Mozilla Public License v. 2.0](https://www.mozilla.org/en-US/MPL/2.0/).

This work is licensed under the Foundry Virtual Tabletop [EULA — Limited License for Package Development](https://foundryvtt.com/article/license/).

Heroes Unbound™ is a trademark of Aldo J. Regalado. The game rules and content are © Aldo J. Regalado. All rights reserved.

## Contact

For questions, bug reports, or support, reach out via Discord: `tgidragonfly`
