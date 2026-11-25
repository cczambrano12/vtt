/**
 * A d20 (icosahedron) seen face-on: the hexagonal silhouette, the front
 * triangle with its "20", and the edges to the faces around it.
 */
export function D20Icon({ size = 24, className }: { size?: number; className?: string }) {
  return (
    <svg
      className={className}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.4}
      strokeLinejoin="round"
      strokeLinecap="round"
      aria-hidden="true"
      focusable="false"
    >
      {/* Silhouette */}
      <path d="M12 1.8 20.8 6.9v10.2L12 22.2 3.2 17.1V6.9Z" />
      {/* Front face */}
      <path d="M12 5.8 17.9 16.1H6.1Z" fill="currentColor" fillOpacity={0.18} />
      {/* Edges to the surrounding faces */}
      <path d="M12 1.8v4M3.2 6.9 12 5.8l8.8 1.1M3.2 6.9l2.9 9.2M20.8 6.9l-2.9 9.2M3.2 17.1l2.9-1M20.8 17.1l-2.9-1M6.1 16.1 12 22.2l5.9-6.1" />
      <text
        x="12"
        y="14.3"
        textAnchor="middle"
        fontSize="4"
        fontWeight="700"
        fill="currentColor"
        stroke="none"
        fontFamily="system-ui, sans-serif"
      >
        20
      </text>
    </svg>
  )
}
