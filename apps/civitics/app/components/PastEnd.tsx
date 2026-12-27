/** An address whose page is past the list's last one. The list is not empty, so it does not say so. */
export function PastEnd({ page, first }: { page: number; first: string }) {
  return (
    <div className="border border-dashed border-rule bg-card p-8 text-center text-sm text-ink-soft">
      This list has no page {page.toLocaleString("en-US")}.{" "}
      <a href={first} className="font-medium text-accent hover:underline">
        Go to the first page
      </a>
    </div>
  );
}
