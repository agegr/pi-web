import { startBackEntries } from "@/lib/back-entries";

// Runs before hydration, and so before Next's router listens for popstate.
startBackEntries();
