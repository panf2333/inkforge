import type { Character, Relation } from "../api";

// Characters on a circle, relations as labelled arrows. Enough for a short
// story's 3-8 characters; a force layout can replace it for long novels.
export default function RelationGraph({ characters, relations }: { characters: Character[]; relations: Relation[] }) {
  const W = 640;
  const H = 380;
  const R = Math.min(W, H) / 2 - 60;
  const cx = W / 2;
  const cy = H / 2;
  const pos = new Map(
    characters.map((c, i) => {
      const a = (i / characters.length) * Math.PI * 2 - Math.PI / 2;
      return [c.id, { x: cx + R * Math.cos(a), y: cy + R * Math.sin(a), c }];
    }),
  );
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="relgraph" role="img" aria-label="人物关系图">
      <defs>
        <marker id="arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
          <path d="M0 0L10 5L0 10z" fill="var(--accent)" />
        </marker>
      </defs>
      {relations.map((r) => {
        const a = pos.get(r.from_id);
        const b = pos.get(r.to_id);
        if (!a || !b) return null;
        // Shorten the line so it stops at the node edge, and bend it a bit so
        // A→B and B→A don't overlap.
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const len = Math.hypot(dx, dy) || 1;
        const ux = dx / len;
        const uy = dy / len;
        const sx = a.x + ux * 30;
        const sy = a.y + uy * 30;
        const ex = b.x - ux * 34;
        const ey = b.y - uy * 34;
        const mx = (sx + ex) / 2 - uy * 22;
        const my = (sy + ey) / 2 + ux * 22;
        return (
          <g key={r.id}>
            <path d={`M${sx},${sy} Q${mx},${my} ${ex},${ey}`} className="reledge" markerEnd="url(#arrow)" />
            <text x={mx} y={my} className="rellabel" textAnchor="middle">
              {r.type}
            </text>
          </g>
        );
      })}
      {[...pos.values()].map(({ x, y, c }) => (
        <g key={c.id}>
          <circle cx={x} cy={y} r={28} className={`relnode ${roleClass(c.role)}`} />
          <text x={x} y={y + 5} textAnchor="middle" className="relname">
            {c.name.length > 3 ? c.name.slice(0, 3) : c.name}
          </text>
          <text x={x} y={y + 46} textAnchor="middle" className="relrole">
            {c.role}
          </text>
        </g>
      ))}
    </svg>
  );
}

function roleClass(role: string) {
  if (/女主|男主|主角/.test(role)) return "lead";
  if (/反派|对手/.test(role)) return "rival";
  return "";
}
