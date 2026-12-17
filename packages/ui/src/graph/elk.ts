/**
 * Graph layout with ELK (I.5): layered, left to right. In the app the layout runs in a Web Worker
 * (`configureElk({ workerUrl })` with a copy of elkjs's worker script), so a large plan never blocks
 * the page; elsewhere (Storybook, tests) the bundled engine runs on the main thread.
 */

export interface LayoutNode {
  id: string;
  width: number;
  height: number;
}

export interface LayoutEdge {
  id: string;
  source: string;
  target: string;
}

export interface Positioned {
  id: string;
  x: number;
  y: number;
}

interface ElkLike {
  layout(graph: unknown): Promise<{ children?: Array<{ id: string; x?: number; y?: number }> }>;
}

let workerUrl: string | undefined;
let engine: Promise<ElkLike> | undefined;

export function configureElk(o: { workerUrl?: string | undefined }): void {
  workerUrl = o.workerUrl;
  engine = undefined;
}

async function elk(): Promise<ElkLike> {
  if (!engine) {
    engine = (async () => {
      if (workerUrl && typeof Worker !== "undefined") {
        const { default: ELK } = await import("elkjs/lib/elk-api.js");
        const url = workerUrl;
        return new ELK({ workerFactory: () => new Worker(url) }) as unknown as ElkLike;
      }
      const { default: ELK } = await import("elkjs/lib/elk.bundled.js");
      return new ELK() as unknown as ElkLike;
    })();
  }
  return engine;
}

export async function layout(
  nodes: LayoutNode[],
  edges: LayoutEdge[],
  direction: "RIGHT" | "DOWN" = "RIGHT",
): Promise<Positioned[]> {
  const graph = {
    id: "root",
    layoutOptions: {
      "elk.algorithm": "layered",
      "elk.direction": direction,
      "elk.layered.spacing.nodeNodeBetweenLayers": "72",
      "elk.spacing.nodeNode": "32",
      "elk.layered.nodePlacement.strategy": "BRANDES_KOEPF",
    },
    children: nodes.map((n) => ({ id: n.id, width: n.width, height: n.height })),
    edges: edges.map((e) => ({ id: e.id, sources: [e.source], targets: [e.target] })),
  };
  const out = await (await elk()).layout(graph);
  return (out.children ?? []).map((c) => ({ id: c.id, x: c.x ?? 0, y: c.y ?? 0 }));
}
