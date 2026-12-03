export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { Store } = await import("@promptwerk/storage");
    const { reconcileJobs } = await import("@promptwerk/research/jobs");
    const store = new Store();
    try {
      reconcileJobs(store);
    } finally {
      store.close();
    }
  }
}
