# Promptwerk

Promptwerk is a local web application for preparing, versioning and running structured prompts. It combines a task description with project context, acceptance criteria, reusable instructions and an output format. The interface is in German.

## Getting started

Install Node.js 24.12 or later within Node 24, and npm 11. From the repository directory, run:

```sh
npm ci
npm run dev
```

Open [Promptwerk locally](http://127.0.0.1:3000). SQLite stores your work on this computer. The server binds to the loopback interface and is designed for one local user. In environments where the native SQLite dependency needs compilation, install the build tools for your platform. Docker is needed for the isolated code evaluation, but not for creating or saving prompts.

## Create, save and reuse a prompt

1. In **Prompt Studio**, pick **Code generieren**. Enter a task such as `Schreibe eine TypeScript-Funktion, die Grad Celsius in Grad Fahrenheit umrechnet.` Enter `TypeScript` as the stack and `Nur der Funktionscode` as the output format.
2. Select **Prompt erstellen**. Promptwerk assembles the prompt locally. In **Erweiterte Einstellungen**, you can add project context, requirements, acceptance criteria and reusable instructions.
3. Check the preview and make any edits. Select **Prompt speichern**. In **Bibliothek**, reopen the prompt, save a new version, compare versions or export the text.
4. By default, the application uses the offline Mock. For an optional real request, configure OpenAI under **Einstellungen** and confirm the request in the Studio. The input-token preview is an estimate. Provider usage is recorded separately, and monetary figures are estimates based on a configured tariff.

## Run the offline example

In **Experimente**, select **Synthetic Demo** and create a plan. The included examples have deterministic mock responses, so the resulting figures demonstrate the workflow. For evaluation, build the local evaluator image as described in [Evaluator setup](docs/EVALUATOR.md). Promptwerk can then assess the saved responses and export the example results for offline analysis.

## Development checks

```sh
npm run verify
```

The command checks types, runs the test suite and builds the application. To launch the build locally, use `npm start`.

The application source and included examples are distributed under the [MIT License](LICENSE). Dependencies retain their own licenses.
