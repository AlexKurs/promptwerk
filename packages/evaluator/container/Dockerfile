FROM node:24.12.0-bookworm-slim@sha256:7326fb2dbdce998edd72140946851be64ef4a643e8715e138ca467e8e9d92c99
WORKDIR /harness
COPY reporter.mjs /harness/reporter.mjs
USER 10001:10001
ENTRYPOINT ["node", "--test", "--experimental-test-coverage", "--test-coverage-include=/input/target.ts", "--test-reporter=/harness/reporter.mjs", "/input/suite.test.ts"]
