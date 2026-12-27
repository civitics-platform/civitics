/** The list's rows while another state, or the former members, are being read. */
export function OfficialsSkeleton() {
  return (
    <div role="status" className="space-y-3 px-4 py-3">
      <span className="sr-only">Loading officials…</span>
      {[1, 2, 3, 4, 5, 6, 7, 8].map((i) => (
        <div
          key={i}
          className="h-14 animate-pulse border border-rule bg-paper-2"
        />
      ))}
    </div>
  );
}
