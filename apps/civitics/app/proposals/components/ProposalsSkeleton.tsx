/** The results while a filter, a search or another page of them is being read. */
export function ProposalsSkeleton() {
  return (
    <div role="status">
      <span className="sr-only">Loading proposals…</span>
      <div className="mb-4 h-5 w-48 animate-pulse bg-rule/50" />
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {[1, 2, 3, 4, 5, 6].map((i) => (
          <div
            key={i}
            className="h-48 animate-pulse border border-rule bg-card"
          />
        ))}
      </div>
    </div>
  );
}
