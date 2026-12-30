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
- **Hazard** — Fires, floods, explosions and other dangers (pp.92–94): one rating with Max and Current, Qualities, an Areas & Spread box, and Kinetic with Enhanced Knockback. A Hazard attacks everyone exposed with one roll (each target clicks Defend), defends with its rating, loses 1D per consequence and dissipates at 0D.
- **Super Vehicle** — Vehicle built from Resource Dice: Size (with per-session double rolls), Physical Defense, Security, Aptitudes, Resistances, Distinctions, and Powers, with optional Sentience.

### Dice Mechanics

- **Panel Initiative** — No dice, no stats. Choose between revealing the full Panel order at the start of each Page, or having the GM draw Panels one at a time. Includes holding a Panel and Seize the Panel for Super Speed.
- **Roll Windows** — The sheet's Action, Attack and Defense buttons each open their own window. A dice icon beside an Aptitude, Resistance or Power asks which kind of roll it is first; rolled Situations go straight to Action.
- **Roll With** — Every window lists what the sheet can roll (Aptitudes, current Resistances, Powers and their rollable Sub-Powers), grouped and starting on "Choose…", plus Other for a typed pool. Multiform and Omni-Power ratings are build budgets, so they aren't listed and get no dice icon.
- **Defend Button** — Attack cards carry a Defend button. Select your token (or use your assigned character) and click it: the defense opens with the Attack Count and maneuver filled in. Critical Strike bonus dice are rolled on the defense card when the attack hits, and checked for Knockback.
- **Maneuvers and Common Actions** — Each tab has one dropdown, and only the chosen option's rules appear. Choosing an option fills in fixed numbers (pool, TN) but never Benefits. Rolling a Power or Situation whose name says what it is (Healing, Luck, Enrage...) opens on that option.
- **Chat Cards That Say What Happens** — Cards name the maneuver and spell out the result: Action Dice and consequences from Push the Limits, dice restored by Rally / Healing / Regeneration / Recharge, the Luck or Unluck effect for the Success Level, Enrage, Dependence, Susceptibility, Exceptional Lifts, grapples, and Critical, Precision and Tactical Strikes.
- **Defense Rolls** — Dice pool vs. the incoming Attack Count, with the incoming maneuver chosen on the card, automatic consequences and the knockout when an attack beats the defense by 5 or more.
- **Knockback** — Detected from the final Success Total, including Critical Strike bonus dice.
- **Benefits** — On attacks, each side ticks the Common Combat Benefits that favor them (plus Other +1/+2); Full Attack and Full Defense count automatically. The defense card nets the two sides, caps the result at +2, adds it to the favored side and shows the working. Action rolls keep a single Benefit field. Benefits never change dice pools.
- **0D Pools** — A pool at 0D or below can't be rolled and counts 0 successes before Benefits.
- **Double Rolls** — Available on all roll types.

### Character Sheets

- Comic book–inspired, PDF-style layout with a "Heroes Unbound! Presents…" masthead and the team or comic title in the opposite banner
- Drag-and-drop item reordering
- Quick rolls from Aptitude, Resistance, Power and rolled-Situation rows
- Sub-Powers table on the Power sheet (Form, Name, Rating, Rollable, Notes, plus per-row Use boxes, Kinetic and Enhanced KB). Multiform Powers get a dot beside each form heading to mark the current form: the others dim, the "Roll with" list and Seize the Panel use only the current form, and the switch is announced in chat for Multiform forms, Linked Powers and an Omni-Power's current Powers, with a "Paste as text" button that accepts the `# Form` / `Name :: 3D` / `> note` shorthand. Older Powers written in that shorthand are moved into the table automatically.
- **Omni-Powers (9.46.0):** each generated Power gets a square toggle, and any number can be on at once. In the sub-power table, rows sharing a Form / Group make one combined Power and a row with none stands alone. A Cost column (Omni-Powers only) holds the Creation Dice cost when Advantages or Limitations make it differ from the rating. The sheet shows "Active: XD of YD" (red when over), a Dismiss all link, and posts each generate / dismiss to chat. Powers that are off dim and drop out of rolls. With nothing switched on, every Power is available.
- Creation Dice Pool and Advancement ledgers that show when a build balances
- Collapsible Notes section
- Extra movement types under Run (Fly, Swim, Swing, Teleport…): add them with the + in Lifting and Running / Lift & Move; edit by clicking the value, delete in edit mode
- In play mode (sheet locked) the Edit pencil on Situations, Distinctions and Powers is hidden; click an item's name to open it
- **Roll and text fixes (9.52.2)**: "+2" in the Dice ± box counts however the roll is confirmed; two Powers with the same name and rating each use their own Knockback settings; a Power whose parentheses name its Mechanical Element opens by that ("Healing Light (Attack)" no longer opens on Healing); HTML typed into a description shows as text (bold, italics and line breaks work as before). The repository also has a small test set: `node --test tests/rules.test.mjs`.
- **Nested Situations match the rest (9.52.0)**: a Situation written inside a Dependent NPC (a line starting with #) now looks like a top-level one: the name in bold, the (Type) in regular weight, and any trailing dice such as "3D" kept inline, in regular weight after the type, so they read as part of the Dependent NPC's total (9.52.1).
- **Build checks (9.51.0)** — under the balance row, Hero sheets list what the rules in Chapter 3 would flag: Situations or Creation Dice left to place or overspent (villains: no more than 30D of Situations), more than 10D in one Situation type (Alter Ego 5D, Always On 4D, Unluck 3D), Aptitudes or Resistances outside 2D–5D, and a Power with no Allocation or one costing under 1D. They are advice only, hidden in print, and gone once the build is clean.
- **Comic Page sheets are the only actor sheets (9.50.0)** — every actor type opens in the Comic Page layout. The classic sheets, made Legacy in 9.49.0, are gone from the sheet menu; an actor that was still set to one opens in the Comic Page sheet, and the stale setting is cleared the first time a GM loads the world. The classic Color Themes, Always Use My Theme and the Custom Theme menu were retired in 9.49.0: item editors use the Bronze Age look, and the Comic Page sheets have their own Theme button.
- **Comic Page hero sheet (9.41.0)** — an alternate hero layout modelled on the printed comic-page sheet: yellow name banner, portrait beside the identity grid, Lift & Move and Situations on the left, Distinctions and Powers on the right, item descriptions in blue under each item, and an In Play bar (Action / Attack / Defense, Action Dice Saved, Rally Used) pinned to the bottom of the window. Every control of the classic sheet is there except Aptitude notes. It has its own themes, picked per actor from the sheet's Theme button: Default, Golden Age (Pulp), Golden Age (War), Silver Age (Standard), Silver Age (Cosmic), Bronze Age (Street Level), Bronze Age (Cosmic), Noir, Modern (Global Defenders), Art Deco, Tropical Modern, Gothic, Atomic Age, Saturday Morning and Cyberpunk / Near Future (the last seven added in 9.48.0). An actor with no theme chosen gets Default. The classic sheet's themes don't apply to it.
- **Comic Page Base and Vehicle sheets (9.44.0)** — the same layout, themes and centred one-page print for Bases and Vehicles.
- **Comic Page Solo/Group and Hazard sheets (9.45.0)** — Rating with Max/Current, Connected To (Solo/Group) or Areas & Spread with Kinetic / Enhanced KB (Hazard), Qualities, Notes and the In Play rollers, with the same themes and centred print.

### Portrait sizes for the Comic Page sheets

The portrait frame crops the picture to fill it, so any image works, but one close to the frame's shape keeps the most of it. Measured frames (screen / print):

| Sheet | Shape | Good size (pixels) | Frame on screen | Frame in print |
|---|---|---|---|---|
| Hero | tall, 4:7 | 600 × 1050 | about 226 × 406 | about 1.6 × 2.9 in |
| Vehicle | tall, 4:7 | 600 × 1050 | about 226 × 416 | about 1.6 × 2.9 in |
| Base | square, 1:1 | 900 × 900 | about 226 × 215 | about 1.6 × 1.6 in |
| Solo/Group, Hazard | 4:5 | 720 × 900 | about 196 × 250–280 | about 1.9 × 2.3 in |

The frame grows a little taller when long names or Anchoring Statements wrap, so keep the face and anything important in the middle, with nothing essential at the edges (lettering in the art is the first thing cropped). These sizes print at roughly 300–350 dpi; bigger files add nothing. Hovering over a portrait on the sheet shows its best size.

### Export to PDF

- One-click "Export to PDF" button on every actor sheet
- Print-optimized layout that hides interactive elements

### Visual Themes

Fifteen Comic Page themes, chosen per actor from the sheet's Theme button. (The ten classic Color Themes were retired in 9.49.0.)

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

- **Sheet Theme:** Pick a Comic Page theme per actor from the sheet's Theme button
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
│       │   ├── hero-comic-sheet.hbs     Hero sheet, Comic Page layout
│       │   ├── base-comic-sheet.hbs     Base sheet, Comic Page layout
│       │   ├── vehicle-comic-sheet.hbs  Vehicle sheet, Comic Page layout
│       │   ├── crowd-comic-sheet.hbs    Solo / Group sheet, Comic Page layout
│       │   ├── hazard-comic-sheet.hbs   Hazard sheet, Comic Page layout
│       │   ├── parts/                   Shared pieces of the Comic Page Base/Vehicle sheets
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
