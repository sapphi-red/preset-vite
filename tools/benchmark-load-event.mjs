#!/usr/bin/env node
import { spawn } from "node:child_process";
import { mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.join(__dirname, "..");
const benchmarkRoot = path.join(repoRoot, "benchmark");
const viteBin = path.join(repoRoot, "node_modules", "vite", "bin", "vite.js");
const viteCacheDirs = [
	path.join(repoRoot, "node_modules", ".vite"),
	path.join(benchmarkRoot, "node_modules", ".vite"),
];

function parseIntOption(value, fallback, optionName) {
	const parsed = Number.parseInt(value ?? "", 10);
	if (!Number.isFinite(parsed) || parsed <= 0) {
		if (value != null) {
			throw new Error(`Invalid value for ${optionName}: "${value}"`);
		}
		return fallback;
	}
	return parsed;
}

function parseArgs(argv) {
	const options = {
		port: 4174,
		host: "127.0.0.1",
		runs: 5,
		warmups: 1,
		files: 1000,
		children: 5,
		useState: false,
		timeoutMs: 30000,
		headed: false,
	};

	for (let i = 0; i < argv.length; i += 1) {
		const arg = argv[i];
		const next = argv[i + 1];

		switch (arg) {
			case "--port":
				options.port = parseIntOption(next, options.port, "--port");
				i += 1;
				break;
			case "--runs":
				options.runs = parseIntOption(next, options.runs, "--runs");
				i += 1;
				break;
			case "--warmups":
				options.warmups = parseIntOption(next, options.warmups, "--warmups");
				i += 1;
				break;
			case "--files":
				options.files = parseIntOption(next, options.files, "--files");
				i += 1;
				break;
			case "--children":
				options.children = parseIntOption(next, options.children, "--children");
				i += 1;
				break;
			case "--use-state":
				options.useState = true;
				break;
			case "--timeout-ms":
				options.timeoutMs = parseIntOption(
					next,
					options.timeoutMs,
					"--timeout-ms",
				);
				i += 1;
				break;
			case "--host":
				if (next == null) {
					throw new Error("Missing value for --host");
				}
				options.host = next;
				i += 1;
				break;
			case "--headed":
				options.headed = true;
				break;
			case "--help":
				printHelp();
				process.exit(0);
				break;
			default:
				throw new Error(`Unknown argument: ${arg}`);
		}
	}

	return options;
}

function printHelp() {
	console.log(`Usage: node tools/benchmark-load-event.mjs [options]

Options:
  --runs <n>          Number of measured runs (default: 5)
  --warmups <n>       Number of warmup runs (default: 1)
  --files <n>         Number of generated component files (default: 1000)
  --children <n>      Child nodes rendered in each component (default: 5)
  --use-state         Add useState to every generated component
  --port <n>          Vite dev server port (default: 4174)
  --host <host>       Vite dev server host (default: 127.0.0.1)
  --timeout-ms <n>    Server startup timeout in ms (default: 30000)
  --headed            Run browser in headed mode
  --help              Show this message
`);
}

function delay(ms) {
	return new Promise(resolve => setTimeout(resolve, ms));
}

function createComponentSource(
	componentName,
	componentIndex,
	childrenPerComponent,
	useState,
) {
	const children = [];
	for (let i = 1; i <= childrenPerComponent; i += 1) {
		children.push(`\t\t\t<p>Item ${componentIndex} / ${i}</p>`);
	}

	const stateImport = useState ? 'import { useState } from "preact/hooks";\n\n' : "";
	const stateInit = useState
		? `\tconst [stateValue] = useState(() => ${componentIndex});\n\n`
		: "";
	const titleText = useState
		? `<h2>Component ${componentIndex} (state {stateValue})</h2>`
		: `<h2>Component ${componentIndex}</h2>`;

	return `${stateImport}export default function ${componentName}() {
${stateInit}\treturn (
\t\t<article class="card">
\t\t\t${titleText}
${children.join("\n")}
\t\t</article>
\t);
}
`;
}

function createAppSource(componentNames, childrenPerComponent, useState) {
	const imports = componentNames
		.map(name => `import ${name} from "./components/${name}";`)
		.join("\n");

	return `${imports}

export const GENERATED_COMPONENT_FILES = ${componentNames.length};
export const CHILDREN_PER_COMPONENT = ${childrenPerComponent};
export const GENERATED_USES_STATE = ${useState};

const components = [${componentNames.join(", ")}];

export function App() {
	return (
		<main>
			{components.map((Component, index) => (
				<Component key={index} />
			))}
		</main>
	);
}
`;
}

async function generateBenchmarkFiles(fileCount, childrenPerComponent, useState) {
	const generatedRoot = path.join(benchmarkRoot, "src", "generated");
	const generatedComponentsRoot = path.join(generatedRoot, "components");
	await rm(generatedRoot, { recursive: true, force: true });
	await mkdir(generatedComponentsRoot, { recursive: true });

	const componentNames = [];
	for (let i = 1; i <= fileCount; i += 1) {
		const componentName = `Component${String(i).padStart(4, "0")}`;
		componentNames.push(componentName);
		await writeFile(
			path.join(generatedComponentsRoot, `${componentName}.tsx`),
			createComponentSource(componentName, i, childrenPerComponent, useState),
			"utf-8",
		);
	}

	await writeFile(
		path.join(generatedRoot, "App.tsx"),
		createAppSource(componentNames, childrenPerComponent, useState),
		"utf-8",
	);
}

async function clearViteOptimizeDepsCache() {
	for (const cacheDir of viteCacheDirs) {
		await rm(cacheDir, { recursive: true, force: true });
	}
}

function launchViteServer(options) {
	const viteServer = spawn(
		process.execPath,
		[
			viteBin,
			"--config",
			path.join(benchmarkRoot, "vite.config.mts"),
			"--host",
			options.host,
			"--port",
			String(options.port),
			"--strictPort",
		],
		{
			cwd: benchmarkRoot,
			stdio: ["ignore", "pipe", "pipe"],
		},
	);

	viteServer.stdout?.on("data", chunk => process.stdout.write(chunk));
	viteServer.stderr?.on("data", chunk => process.stderr.write(chunk));
	return viteServer;
}

async function waitForServerReady(url, serverProc, timeoutMs) {
	const start = Date.now();

	while (Date.now() - start < timeoutMs) {
		if (serverProc.exitCode != null) {
			throw new Error(
				`Vite dev server exited unexpectedly with code ${serverProc.exitCode}`,
			);
		}

		try {
			const res = await fetch(url);
			if (res.ok) {
				return;
			}
		} catch (error) {
			// Retry until timeout
		}

		await delay(100);
	}

	throw new Error(`Timed out waiting for Vite dev server at ${url}`);
}

function summarize(values) {
	const sorted = [...values].sort((a, b) => a - b);
	const sum = values.reduce((acc, value) => acc + value, 0);
	const avg = sum / values.length;
	const variance =
		values.reduce((acc, value) => acc + (value - avg) ** 2, 0) / values.length;
	const median = sorted[Math.floor(sorted.length / 2)];

	return {
		min: sorted[0],
		max: sorted[sorted.length - 1],
		avg,
		median,
		stddev: Math.sqrt(variance),
	};
}

async function stopProcess(childProc) {
	if (childProc.exitCode != null) {
		return;
	}

	await new Promise(resolve => {
		const timeout = setTimeout(() => {
			childProc.kill("SIGKILL");
		}, 5000);

		childProc.once("close", () => {
			clearTimeout(timeout);
			resolve();
		});

		childProc.kill("SIGTERM");
	});
}

async function run() {
	const options = parseArgs(process.argv.slice(2));
	const baseUrl = `http://${options.host}:${options.port}`;

	console.log(
		`Generating ${options.files} component files (${options.children} children/component, useState=${options.useState})...`,
	);
	await generateBenchmarkFiles(options.files, options.children, options.useState);

	let chromium;
	try {
		({ chromium } = await import("playwright"));
	} catch (error) {
		console.error(
			'Missing dependency "playwright". Install it with: npm install -D playwright',
		);
		throw error;
	}

	const browser = await chromium.launch({ headless: !options.headed });
	try {
		const measuredResults = [];

		console.log(
			`Running load-event benchmark (${options.warmups} warmups, ${options.runs} measured runs, Vite restarted each run)...`,
		);

		for (let runIndex = 0; runIndex < options.warmups + options.runs; runIndex += 1) {
			const isWarmup = runIndex < options.warmups;
			await clearViteOptimizeDepsCache();
			const viteServer = launchViteServer(options);
			let result;

			try {
				await waitForServerReady(baseUrl, viteServer, options.timeoutMs);
				const context = await browser.newContext();
				try {
					const page = await context.newPage();
					const requestUrl = new URL(baseUrl);
					requestUrl.searchParams.set("run", String(runIndex + 1));
					requestUrl.searchParams.set("t", `${Date.now()}-${runIndex}`);

					await page.goto(requestUrl.toString(), { waitUntil: "load" });

					result = await page.evaluate(() => {
						const nav = performance.getEntriesByType("navigation")[0];
						const loadEventMs =
							nav != null ? nav.loadEventEnd - nav.startTime : performance.now();
						const domContentLoadedMs =
							nav != null
								? nav.domContentLoadedEventEnd - nav.startTime
								: performance.now();
						const appStats = window.__BENCHMARK_STATS;

						return {
							loadEventMs,
							domContentLoadedMs,
							usesState: appStats?.usesState ?? false,
							renderToPaintMs: appStats?.renderToPaintMs ?? NaN,
						};
					});
				} finally {
					await context.close();
				}
			} finally {
				await stopProcess(viteServer);
			}

			const prefix = isWarmup ? "warmup" : `run ${measuredResults.length + 1}`;
			console.log(
				`${prefix}: load=${result.loadEventMs.toFixed(2)}ms, dcl=${result.domContentLoadedMs.toFixed(2)}ms, render-to-paint=${result.renderToPaintMs.toFixed(2)}ms, usesState=${result.usesState}`,
			);

			if (!isWarmup) {
				measuredResults.push(result.loadEventMs);
			}
		}

		const stats = summarize(measuredResults);
		console.log("\nSummary (load event)");
		console.log(`component files: ${options.files}`);
		console.log(`children/component: ${options.children}`);
		console.log(`useState in components: ${options.useState}`);
		console.log(`runs: ${options.runs}`);
		console.log(`avg: ${stats.avg.toFixed(2)}ms`);
		console.log(`median: ${stats.median.toFixed(2)}ms`);
		console.log(`min: ${stats.min.toFixed(2)}ms`);
		console.log(`max: ${stats.max.toFixed(2)}ms`);
		console.log(`stddev: ${stats.stddev.toFixed(2)}ms`);
	} finally {
		await browser.close();
	}
}

run().catch(error => {
	console.error(error);
	process.exit(1);
});
