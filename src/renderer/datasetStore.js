function makeId() {
  return `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 9)}`;
}

/**
 * Local-only dataset session store.
 * This is intentionally UI-agnostic so we can plug in scoring later.
 */
export function createDatasetStore() {
  /** @type {{id:string,name:string,dataUrl:string}[]} */
  let images = [];
  /** @type {Set<() => void>} */
  const listeners = new Set();

  function notify() {
    listeners.forEach((fn) => fn());
  }

  return {
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    getState() {
      return {
        images: [...images]
      };
    },
    clear() {
      images = [];
      notify();
    },
    removeImage(id) {
      images = images.filter((x) => x.id !== id);
      notify();
    },
    addImages(items) {
      const next = (items || [])
        .filter((x) => x && typeof x.dataUrl === "string" && typeof x.name === "string")
        .map((x) => ({
          id: makeId(),
          name: x.name,
          dataUrl: x.dataUrl
        }));

      if (next.length === 0) return;
      images = images.concat(next);
      notify();
    }
  };
}

