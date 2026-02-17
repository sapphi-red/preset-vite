import { defineConfig } from "vite";
import preact from "../dist/esm/index.js";

export default defineConfig({
	plugins: [preact()],
});
