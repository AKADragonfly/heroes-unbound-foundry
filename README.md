# Heroes Unbound D10 — Foundry VTT System

A complete [Foundry Virtual Tabletop](https://foundryvtt.com/) system implementation for **Heroes Unbound**, a D10-based superhero RPG by Aldo J. Regalado (Dragonfly Studios).

Heroes Unbound is a superhero RPG built around a success-counting D10 resolution system, Panel-based initiative, and a deep power construction framework inspired by classic superhero games.

---

## Features

### Actor Types
- **Hero** — Full character sheet with tabbed layout: Title, Situations, Characteristics, Skills, Powers, Aptitudes, Resistances, Distinctions, Combat
- **Crowd** — NPC group sheet for mobs and supporting characters
- **Base Operations** — Headquarters and base of operations sheet
- **Vehicle** — Vehicle sheet with stats and upgrade tracking

### Core Mechanics
- D10 success-counting resolution system
- Panel-based initiative tracker
- Anchoring statement framework
- Full power construction system with modifiers and limitations
- Aptitude and resistance tracking
- Situation tracking with automatic totaling

### Visual Themes
Six color themes selectable per-client in System Settings:
| Theme | Description |
|---|---|
| Four-Color | Bright classic superhero palette (default) |
| Vintage | Warm golden-age tones |
| Cosmic | Silver-age cosmic palette |
| Saturday Morning | Animated series inspired |
| Noir | Dark high-contrast |
| Dark | Full dark mode |

---

## Installation

### Via Foundry (recommended)
1. Open Foundry VTT and go to **Game Systems → Install System**
2. Paste the following manifest URL:
```
https://raw.githubusercontent.com/AKADragonfly/heroes-unbound-foundry/main/heroes-unbound-d10/system.json
```
3. Click Install

### Manual Installation
1. Download the latest release zip from the [Releases page](https://github.com/AKADragonfly/heroes-unbound-foundry/releases)
2. Extract the `heroes-unbound-d10` folder into your Foundry VTT `Data/systems/` directory
3. Restart Foundry VTT

---

## Compatibility

| Foundry Version | Status |
|---|---|
| v13 | ✅ Verified |
| v12 | ✅ Compatible |
| v11 and below | ❌ Not supported |

---

## Credits

**Game Design:** Aldo J. Regalado — [Dragonfly Studios](https://github.com/AKADragonfly)

**Foundry Implementation:** Aldo J. Regalado ([@AKADragonfly](https://github.com/AKADragonfly))

This project builds on experience developing the Champions Now Foundry system.

---

## License

This Foundry VTT system implementation is licensed under the [Mozilla Public License 2.0](LICENSE).

The MPL 2.0 is an open source license that allows free use, modification, and distribution. Any modifications to the files in this repository must be released under the same license.

Heroes Unbound is the intellectual property of Aldo J. Regalado / Dragonfly Studios.

---

## Contributing

Bug reports and feature requests are welcome via [GitHub Issues](https://github.com/AKADragonfly/heroes-unbound-foundry/issues).
