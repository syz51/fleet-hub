import { createSignal, onCleanup, type Accessor } from "solid-js";
import type { Collection } from "@tanstack/db";

/**
 * Native Solid 2.0 reactive bridge for any `@tanstack/db` Collection or
 * `createLiveQueryCollection` differential-dataflow view.
 * Subscribes once, projects updates synchronously into a Solid 2.0 signal,
 * and unsubscribes automatically on owner disposal.
 */
export function useCollectionRows<T extends object>(
  collection: Collection<T, string | number>,
): Accessor<T[]> {
  const [rows, setRows] = createSignal<T[]>(collection.toArray);

  const sub = collection.subscribeChanges(() => {
    setRows(() => collection.toArray);
  });

  // Ensure lazy/live-query collections start streaming immediately.
  if (collection.status === "idle") {
    void collection.preload().then(() => {
      setRows(() => collection.toArray);
    });
  }

  onCleanup(() => {
    sub.unsubscribe();
  });

  return rows;
}
