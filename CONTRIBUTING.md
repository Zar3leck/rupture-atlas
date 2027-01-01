# Contributing to Rupture Atlas

Thank you for helping. Bug reports, translations, documentation and code are all welcome. Please read this page before opening an issue or a pull request, and follow the [code of conduct](CODE_OF_CONDUCT.md).

## Reporting a bug

Open an issue with the *Bug report* form. Include the Rupture Atlas version (first lines of the log), the game build, how you run it (Unraid, Compose or CLI) and the relevant log lines.

Before posting a log, check that it holds nothing private. Rupture Atlas never writes passwords or player IDs, but the game's own output can contain player addresses, and the *server online* block shows your public IP address unless *Public address in the log* is set to *Hide*.

**Security problems are never reported in a public issue.** See [SECURITY.md](SECURITY.md).

## Suggesting a feature

Open an issue with the *Feature request* form and describe the need before the solution. For a large change, wait for a maintainer's answer before writing code: it saves everyone's time.

## Translations

The interface texts live in `web/public/i18n/<language>.json`, one file per language, with the same keys as `en.json`. Names taken from the game (items, buildings, places) come from the game's own translations and are not edited by hand.

To fix or complete a translation, edit the language file and run `node tests/run.cjs i18n`: it checks that every key exists in every language, that placeholders such as `{0}` match, and that no text was left in English by mistake.

## Development

### Five minutes to start

With Node.js 20 or later, and nothing else to install:

```bash
git clone https://github.com/Zar3leck/rupture-atlas.git
cd rupture-atlas
node tests/run.cjs
```

[Architecture](docs/architecture.md) shows how the parts fit together, where each thing lives, and gives recipes for the common changes: a setting, a command, a live figure, a text, a new version of the game.

### Ground rules

- **No dependencies.** Node.js only, with its built-in modules: no npm package, no build step, no framework. Server code is CommonJS (`.cjs`) and runs on Node.js 20, the version of Debian trixie. Browser code is plain JavaScript.
- **The game stays intact.** No file of the game is changed, and players install nothing. What the game does not open is done by the [server module](docs/server-module.md), loaded beside it, which can be turned off: the server must always start without it.
- **Talk to the game with care.** Only the calls of the closed lists, one at a time: see [Talking to the game](docs/architecture.md#talking-to-the-game). Some calls stop the server.
- **Never lose a world.** A change of a save stops the game, keeps an archive, checks the result. In doubt, refuse.
- **Never log a secret.** No password, password file content, token, player ID or player name in the log or in an error sent to the page.
- **Users first.** Every message written to the log or shown in the interface must be clear to someone who is not technical, in plain words.
- **Tests come with the change.** A fix comes with a test that fails without it. Tests use synthetic data in temporary folders: no network, no game, no Steam account, no Docker.
- **Style.** Follow the style of the file you edit. English for code, comments and commit messages. UTF-8 and LF line endings (see `.editorconfig`).
- **Game files.** Do not add data or images extracted from the game without discussing it first: they belong to Creepy Jar.

### Running the tests

With Node.js 20 or later:

```bash
node tests/run.cjs            # every test
node tests/run.cjs web        # only the files whose path contains "web"
```

### Building and running the image

```bash
docker build -t rupture-atlas:dev .
```

The build runs every test on the exact files that go into the image, and stops if one fails. Run your build on an **empty** data volume, never on a server people play on:

```bash
docker run -d --name rupture-atlas-dev --stop-timeout 100 \
  -p 7777-7786:7777-7786/udp -p 8780:8780/tcp \
  -v rupture-atlas-dev:/home/steam/server-files \
  -e ADMIN_STEAM_ID=7656119xxxxxxxxxx rupture-atlas:dev
```

## Pull requests

1. Fork the repository and create a branch from `main`.
2. Keep a pull request to one subject. Small pull requests are reviewed faster.
3. Run `node tests/run.cjs` and, if you changed the container side, build the image.
4. Update the documentation in `docs/` and the *Unreleased* section of [CHANGELOG.md](CHANGELOG.md) when users would notice the change.
5. Fill in the pull request template: what changes, why, and how you tested it.

The tests run automatically on every pull request. A maintainer reviews it, may ask for changes, and merges it once the tests pass.

## License of contributions

Rupture Atlas is licensed under the [GNU AGPL v3.0 or later](LICENSE). By submitting a contribution, you agree that it is licensed under the same terms, and you confirm that you have the right to submit it, as described by the [Developer Certificate of Origin](https://developercertificate.org/). Sign off your commits to say so:

```bash
git commit -s -m "Fix the countdown after a forced stop"
```
