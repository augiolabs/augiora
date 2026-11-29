/**
 * The layout of a `diagram` element: nodes in layers, top to bottom, each a layer below the nodes that point to it,
 * side by side within a layer, filling the region. Pure, so the validator (does each label fit?), the compiler (the
 * boxes it stores) and the player all see the same picture, and no author ever places a box by hand.
 */

export type DiagramNodeInput = { id: string; label: string };
export type DiagramEdgeInput = { from: string; to: string };
export type DiagramInput = {
  nodes: DiagramNodeInput[];
  edges: DiagramEdgeInput[];
  x?: number;
  y?: number;
  w?: number;
  h?: number;
};

export type NodeBox = { id: string; x: number; y: number; w: number; h: number };
export type EdgePath = { from: string; to: string; points: [number, number][] };

/** The default region: the safe area under a title line. */
export const DIAGRAM_BOX = { x: 60, y: 200, w: 960, h: 1300 } as const;
export const MAX_NODES = 12;
export const MAX_EDGES = 16;
/** Node label: small caps between these sizes, as large as its node allows. */
export const NODE_LABEL_SIZE = 40;
const MAX_LABEL_SIZE = 60;
const NODE_LABEL_SPACING = 3;
const GAP_X = 28;
/** Vertical room an edge needs between two layers. */
const MIN_GAP_Y = 70;
/** The most room between two layers: a short diagram is not stretched over its whole region. */
const MAX_GAP_Y = 150;
/** Room kept right of the nodes for an edge that runs back up, so it never rides a node's border. */
const GUTTER = 48;
const MAX_NODE_H = 170;
/** A lone node in a layer is not stretched across the whole width. */
const MAX_NODE_W = 620;
/** Padding inside a node on each side of its label. */
export const NODE_PAD = 24;

/** Estimated width of a node label in canvas px (small caps run about 0.62 em per character, plus spacing). */
export const labelWidth = (label: string, size = NODE_LABEL_SIZE): number =>
  Math.ceil(label.length * (0.62 * size + NODE_LABEL_SPACING));

/** The largest label size (NODE_LABEL_SIZE up to MAX_LABEL_SIZE) whose label fits its node; null when even the smallest does not. */
export function labelSizeFor(label: string, box: { w: number; h: number }): number | null {
  const tallest = Math.max(NODE_LABEL_SIZE, Math.min(MAX_LABEL_SIZE, Math.floor(box.h * 0.32)));
  for (let size = tallest; size >= NODE_LABEL_SIZE; size--)
    if (labelWidth(label, size) + 2 * NODE_PAD <= box.w) return size;
  return null;
}

/** Layer of each node: the longest path from a node nothing points to. Edges that close a cycle are ignored. */
function layersOf(input: DiagramInput): Map<string, number> {
  const ids = input.nodes.map((n) => n.id);
  const out = new Map(ids.map((id) => [id, [] as string[]]));
  for (const e of input.edges) if (e.from !== e.to && out.has(e.from) && out.has(e.to)) out.get(e.from)!.push(e.to);
  // Depth-first from the nodes in order; an edge to a node still on the stack is a back edge and does not layer.
  const state = new Map<string, "open" | "done">();
  const forward: [string, string][] = [];
  const visit = (id: string) => {
    state.set(id, "open");
    for (const to of out.get(id)!) {
      if (state.get(to) === "open") continue;
      forward.push([id, to]);
      if (!state.has(to)) visit(to);
    }
    state.set(id, "done");
  };
  for (const id of ids) if (!state.has(id)) visit(id);
  const layer = new Map(ids.map((id) => [id, 0]));
  // Longest path by relaxation; the forward edges form a DAG, so |nodes| rounds settle it.
  for (let i = 0; i < ids.length; i++)
    for (const [a, b] of forward) if (layer.get(b)! < layer.get(a)! + 1) layer.set(b, layer.get(a)! + 1);
  return layer;
}

export function layoutDiagram(input: DiagramInput): { nodes: NodeBox[]; edges: EdgePath[] } {
  const box = {
    x: input.x ?? DIAGRAM_BOX.x,
    y: input.y ?? DIAGRAM_BOX.y,
    w: input.w ?? DIAGRAM_BOX.w,
    h: input.h ?? DIAGRAM_BOX.h,
  };
  const layer = layersOf(input);
  const count = Math.max(1, ...[...layer.values()].map((l) => l + 1));
  const rows: string[][] = Array.from({ length: count }, () => []);
  for (const n of input.nodes) rows[layer.get(n.id)!]!.push(n.id);
  // One barycentre pass: a node sits under the average place of the nodes that point to it.
  const place = new Map<string, number>();
  rows.forEach((row, r) => {
    if (r > 0) {
      const score = (id: string) => {
        const from = input.edges.filter((e) => e.to === id && place.has(e.from)).map((e) => place.get(e.from)!);
        return from.length ? from.reduce((s, v) => s + v, 0) / from.length : Number.POSITIVE_INFINITY;
      };
      row.sort((a, b) => score(a) - score(b));
    }
    row.forEach((id, i) => place.set(id, (i + 0.5) / row.length));
  });

  // An edge back up (a cycle) or within a layer runs in a gutter on the right, so the nodes leave it free.
  const goesUp = input.edges.some((e) => e.from !== e.to && (layer.get(e.to) ?? 0) <= (layer.get(e.from) ?? 0));
  const width = goesUp ? box.w - GUTTER : box.w;
  const pitch = box.h / count;
  const nodeH = Math.min(MAX_NODE_H, Math.max(90, pitch - MIN_GAP_Y));
  const gap = count === 1 ? 0 : Math.min(MAX_GAP_Y, (box.h - nodeH * count) / (count - 1));
  // A short diagram keeps compact layers and sits in the middle of its region.
  const top0 = box.y + (box.h - (nodeH * count + gap * (count - 1))) / 2;
  const nodes: NodeBox[] = [];
  const placed = new Map<string, NodeBox>();
  rows.forEach((row, r) => {
    const top = Math.round(top0 + r * (nodeH + gap));
    const parents = row.length === 1 && r > 0 ? input.edges.filter((e) => e.to === row[0] && placed.has(e.from)) : [];
    if (parents.length === 1) {
      // A lone node under one parent takes the parent's column, so the arrow between them runs straight down.
      const p = placed.get(parents[0]!.from)!;
      const box = { id: row[0]!, x: p.x, y: top, w: p.w, h: Math.round(nodeH) };
      nodes.push(box);
      placed.set(box.id, box);
      return;
    }
    const w = Math.min(MAX_NODE_W, (width - GAP_X * (row.length - 1)) / row.length);
    const used = w * row.length + GAP_X * (row.length - 1);
    let left = box.x + (width - used) / 2;
    if (parents.length > 1) {
      // Under several parents: centred below them.
      const mid =
        parents.reduce((sum, e) => sum + placed.get(e.from)!.x + placed.get(e.from)!.w / 2, 0) / parents.length;
      left = Math.min(Math.max(mid - w / 2, box.x), box.x + width - w);
    }
    row.forEach((id, i) => {
      const b = { id, x: Math.round(left + i * (w + GAP_X)), y: top, w: Math.round(w), h: Math.round(nodeH) };
      nodes.push(b);
      placed.set(id, b);
    });
  });

  const at = new Map(nodes.map((n) => [n.id, n]));
  const edges: EdgePath[] = [];
  for (const e of input.edges) {
    const a = at.get(e.from);
    const b = at.get(e.to);
    if (!a || !b || a === b) continue;
    if (b.y > a.y) {
      edges.push({
        from: e.from,
        to: e.to,
        points: [
          [a.x + a.w / 2, a.y + a.h],
          [b.x + b.w / 2, b.y],
        ],
      });
    } else {
      // Up or sideways (a cycle, or within a layer): out of the source's right side, along the gutter, into the target's.
      const gx = box.x + width + GUTTER / 2;
      edges.push({
        from: e.from,
        to: e.to,
        points: [
          [a.x + a.w, a.y + a.h / 2],
          [gx, a.y + a.h / 2],
          [gx, b.y + b.h / 2],
          [b.x + b.w, b.y + b.h / 2],
        ],
      });
    }
  }
  return { nodes, edges };
}
