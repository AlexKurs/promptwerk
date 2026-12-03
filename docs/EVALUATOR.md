# Evaluator setup

The offline demo can generate and store mock responses without Docker. Its evaluation uses a local Docker image. Start Docker and build the image from the repository root:

```sh
npm run experiment -- build-image
```

The command builds the image and records its identity locally so Promptwerk can use it for evaluation. Generated outputs are evaluated in a separate container with limits on execution time and resources. The demo shows the checking and reporting workflow using example tasks and mock responses.
