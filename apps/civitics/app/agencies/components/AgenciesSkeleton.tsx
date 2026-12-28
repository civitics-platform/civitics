/**
 * The agencies while they are being read. It was the page's loading.tsx, which
 * sends a 200 before the list is read (FIX-1575). No filter of this page asks the
 * server for another list, so nothing draws it today.
 */
export function AgenciesSkeleton() {
  return (
    <div className="min-h-screen bg-paper-2">
      <div className="mx-auto max-w-7xl px-4 py-8 sm:px-6 lg:px-8">
        <div className="mb-6 h-8 w-48 animate-pulse rounded bg-rule/40" />
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {[1, 2, 3, 4, 5, 6].map((i) => (
            <div
              key={i}
              className="h-36 animate-pulse border border-rule bg-card"
            />
          ))}
        </div>
      </div>
    </div>
  );
}
