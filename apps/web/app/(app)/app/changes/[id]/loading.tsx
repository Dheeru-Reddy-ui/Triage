/** While a change and its review load: the first read after the API starts can take a while. */
export default function Loading() {
  return (
    <div className="mx-auto flex max-w-7xl flex-col gap-4 px-4 py-6 md:px-6 md:py-8">
      <p role="status" className="text-sm text-ink-muted">
        Loading the change and its review…
      </p>
      <div aria-hidden="true" className="h-40 animate-pulse rounded-lg bg-surface-muted" />
      <div aria-hidden="true" className="h-96 animate-pulse rounded-lg bg-surface-muted" />
    </div>
  );
}
