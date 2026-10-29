import type { Character, Relation } from "../api";

const W = 900;
const H = 520;
const NODE_R = 30;

// Characters on a circle, relations as labelled arrows. Relations between the
// same two people in the same direction are merged into one edge so labels
// don't pile up; the full text is in the edge's tooltip and the list below.
export default function RelationGraph({ characters, relations }: { characters: Character[]; relations: Relation[] }) {
  const R = Math.min(W, H) / 2 - 70;
  const cx = W / 2;
  const cy = H / 2;
  const pos = new Map(
    characters.map((c, i) => {
      const a = (i / characters.length) * Math.PI * 2 - Math.PI / 2;
      return [c.id, { x: cx + R * Math.cos(a), y: cy + R * Math.sin(a), c }];
    }),
  );

  const edges = new Map<string, { from: string; to: string; types: string[]; notes: string[] }>();
  for (const r of relations) {
    const key = `${r.from_id}>${r.to_id}`;
    const e = edges.get(key) ?? { from: r.from_id, to: r.to_id, types: [], notes: [] };
    e.types.push(r.type);
    if (r.note) e.notes.push(`${r.type}：${r.note}`);
    edges.set(key, e);
  }

  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="relgraph" role="img" aria-label="人物关系图">
      <defs>
        <marker id="arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
          <path d="M0 0L10 5L0 10z" fill="var(--accent)" />
        </marker>
      </defs>
      {[...edges.values()].map((e) => {
        const a = pos.get(e.from);
        const b = pos.get(e.to);
        if (!a || !b) return null;
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const len = Math.hypot(dx, dy) || 1;
        const ux = dx / len;
        const uy = dy / len;
        const sx = a.x + ux * (NODE_R + 2);
        const sy = a.y + uy * (NODE_R + 2);
        const ex = b.x - ux * (NODE_R + 6);
        const ey = b.y - uy * (NODE_R + 6);
        // Bend to the left of the direction of travel: A→B and B→A split apart.
        const bend = edges.has(`${e.to}>${e.from}`) ? 46 : 18;
        const mx = (sx + ex) / 2 - uy * bend;
        const my = (sy + ey) / 2 + ux * bend;
        // Label sits on the curve's midpoint (quadratic Bézier at t=0.5).
        const lx = 0.25 * sx + 0.5 * mx + 0.25 * ex;
        const ly = 0.25 * sy + 0.5 * my + 0.25 * ey;
        const label = e.types.join(" / ");
        return (
          <g key={`${e.from}>${e.to}`}>
            <title>{[`${a.c.name} → ${b.c.name}`, ...e.notes].join("\n") || label}</title>
            <path d={`M${sx},${sy} Q${mx},${my} ${ex},${ey}`} className="reledge" markerEnd="url(#arrow)" />
            <text x={lx} y={ly + 4} className="rellabel" textAnchor="middle">
              {label.length > 10 ? `${label.slice(0, 9)}…` : label}
            </text>
          </g>
        );
      })}
      {[...pos.values()].map(({ x, y, c }) => {
        const below = y >= cy;
        return (
          <g key={c.id}>
            <circle cx={x} cy={y} r={NODE_R} className={`relnode ${roleClass(c.role)}`} />
            <text x={x} y={y + 5} textAnchor="middle" className="relname">
              {c.name.length > 3 ? c.name.slice(0, 3) : c.name}
            </text>
            <text x={x} y={below ? y + NODE_R + 18 : y - NODE_R - 8} textAnchor="middle" className="relrole">
              {c.role}
            </text>
          </g>
        );
      })}
    </svg>
  );
}

function roleClass(role: string) {
  if (/女主|男主|主角/.test(role)) return "lead";
  if (/反派|对手/.test(role)) return "rival";
  return "";
}
