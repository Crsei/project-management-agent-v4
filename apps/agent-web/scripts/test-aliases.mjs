import { register } from "node:module";

// Node's test runner does not read tsconfig paths. Register the same source
// aliases the Vite app uses so moved model tests run without a bundler.
register(new URL("./test-alias-hooks.mjs", import.meta.url));
