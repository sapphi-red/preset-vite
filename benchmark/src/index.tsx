import { render } from "preact";
import {
	App,
	CHILDREN_PER_COMPONENT,
	GENERATED_COMPONENT_FILES,
	GENERATED_USES_STATE,
} from "./generated/App";

interface BenchmarkStats {
	componentFileCount: number;
	childrenPerComponent: number;
	usesState: boolean;
	renderToPaintMs: number;
}

declare global {
	interface Window {
		__BENCHMARK_STATS?: BenchmarkStats;
	}
}

const renderStart = performance.now();
render(<App />, document.getElementById("app") as HTMLElement);

requestAnimationFrame(() => {
	requestAnimationFrame(() => {
		window.__BENCHMARK_STATS = {
			componentFileCount: GENERATED_COMPONENT_FILES,
			childrenPerComponent: CHILDREN_PER_COMPONENT,
			usesState: GENERATED_USES_STATE,
			renderToPaintMs: performance.now() - renderStart,
		};
	});
});
