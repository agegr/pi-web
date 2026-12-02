import assert from "node:assert/strict";
import test from "node:test";

async function loadSubject() {
  return import("./initial-navigation.ts");
}

test("uses cwd instead of session when both parameters are present", async () => {
  const { getInitialNavigation } = await loadSubject();
  const result = getInitialNavigation(
    new URLSearchParams({
      cwd: " /work/project ",
      session: "saved-session",
    }),
  );

  assert.deepEqual(result, {
    requestedCwd: "/work/project",
    sessionId: null,
    sidebarCollapsed: false,
  });
});

test("restores session when cwd is absent", async () => {
  const { getInitialNavigation } = await loadSubject();

  assert.deepEqual(
    getInitialNavigation(new URLSearchParams({ session: "saved-session" })),
    { requestedCwd: null, sessionId: "saved-session", sidebarCollapsed: false },
  );
});

test("treats an empty cwd as absent", async () => {
  const { getInitialNavigation } = await loadSubject();

  assert.deepEqual(
    getInitialNavigation(
      new URLSearchParams({ cwd: "  ", session: "saved-session" }),
    ),
    { requestedCwd: null, sessionId: "saved-session", sidebarCollapsed: false },
  );
});

test("preserves a URL-encoded Windows path", async () => {
  const { getInitialNavigation } = await loadSubject();

  assert.deepEqual(
    getInitialNavigation(new URLSearchParams("cwd=C%3A%5CProjects%5Cpi-web")),
    {
      requestedCwd: "C:\\Projects\\pi-web",
      sessionId: null,
      sidebarCollapsed: false,
    },
  );
});

test("keeps the sidebar open when no sidebar parameter is present", async () => {
  const { getInitialNavigation } = await loadSubject();

  assert.deepEqual(getInitialNavigation(new URLSearchParams()), {
    requestedCwd: null,
    sessionId: null,
    sidebarCollapsed: false,
  });
});

test("collapses the sidebar for sidebar=collapsed", async () => {
  const { getInitialNavigation } = await loadSubject();

  assert.deepEqual(
    getInitialNavigation(new URLSearchParams({ sidebar: "collapsed" })),
    {
      requestedCwd: null,
      sessionId: null,
      sidebarCollapsed: true,
    },
  );
});

test("collapses the sidebar when combined with a cwd parameter", async () => {
  const { getInitialNavigation } = await loadSubject();

  assert.deepEqual(
    getInitialNavigation(
      new URLSearchParams({ cwd: "/work/project", sidebar: "collapsed" }),
    ),
    {
      requestedCwd: "/work/project",
      sessionId: null,
      sidebarCollapsed: true,
    },
  );
});

test("collapses the sidebar when combined with a session parameter", async () => {
  const { getInitialNavigation } = await loadSubject();

  assert.deepEqual(
    getInitialNavigation(
      new URLSearchParams({ session: "saved-session", sidebar: "collapsed" }),
    ),
    {
      requestedCwd: null,
      sessionId: "saved-session",
      sidebarCollapsed: true,
    },
  );
});

test("ignores any other sidebar value", async () => {
  const { getInitialNavigation } = await loadSubject();

  assert.deepEqual(
    getInitialNavigation(new URLSearchParams({ sidebar: "expanded" })),
    {
      requestedCwd: null,
      sessionId: null,
      sidebarCollapsed: false,
    },
  );
});

test("parses a URL-encoded sidebar parameter", async () => {
  const { getInitialNavigation } = await loadSubject();

  assert.deepEqual(
    getInitialNavigation(new URLSearchParams("sidebar=collapsed%20")),
    {
      requestedCwd: null,
      sessionId: null,
      sidebarCollapsed: false,
    },
  );
});

test("treats an empty session parameter as absent", async () => {
  const { getInitialNavigation } = await loadSubject();

  assert.deepEqual(
    getInitialNavigation(new URLSearchParams({ session: "" })),
    { requestedCwd: null, sessionId: null, sidebarCollapsed: false },
  );
});

test("withTabOpen fills tab memory only when the URL chose nothing", async () => {
  const { withTabOpen } = await loadSubject();
  const empty = { requestedCwd: null, sessionId: null, sidebarCollapsed: false };
  const tabSession = { kind: "session", sessionId: "tab-session" };

  assert.equal(withTabOpen(empty, null), empty);
  assert.deepEqual(
    withTabOpen(empty, tabSession),
    { requestedCwd: null, sessionId: "tab-session", sessionFromTab: true, sidebarCollapsed: false },
  );

  const fromUrl = { requestedCwd: null, sessionId: "url-session", sidebarCollapsed: false };
  assert.equal(withTabOpen(fromUrl, tabSession), fromUrl);

  const fromCwd = { requestedCwd: "/work/project", sessionId: null, sidebarCollapsed: true };
  assert.equal(withTabOpen(fromCwd, tabSession), fromCwd);
});

test("withTabOpen restores a remembered new-session composer as cwd", async () => {
  const { withTabOpen } = await loadSubject();
  const empty = { requestedCwd: null, sessionId: null, sidebarCollapsed: false };
  const tabNew = { kind: "new", cwd: "/work/project" };

  assert.deepEqual(
    withTabOpen(empty, tabNew),
    { requestedCwd: "/work/project", sessionId: null, sidebarCollapsed: false },
  );

  const fromUrl = { requestedCwd: null, sessionId: "url-session", sidebarCollapsed: false };
  assert.equal(withTabOpen(fromUrl, tabNew), fromUrl);

  const fromCwd = { requestedCwd: "/other", sessionId: null, sidebarCollapsed: false };
  assert.equal(withTabOpen(fromCwd, tabNew), fromCwd);
});

test("first-render navigation matches SSR even when a tab session exists", async () => {
  const { getInitialNavigation, withTabOpen } = await loadSubject();
  const searchParams = new URLSearchParams();
  const ssr = getInitialNavigation(searchParams);
  const firstClientRender = getInitialNavigation(searchParams);

  assert.deepEqual(ssr, firstClientRender);
  assert.equal(ssr.sessionId, null);
  assert.equal(
    withTabOpen(firstClientRender, { kind: "session", sessionId: "tab-session" }).sessionId,
    "tab-session",
  );
  assert.equal(
    withTabOpen(firstClientRender, { kind: "new", cwd: "/work/project" }).requestedCwd,
    "/work/project",
  );
});

test("linkedSessionId names only a session the URL asked for (#1168)", async () => {
  const { getInitialNavigation, linkedSessionId, withTabOpen } = await loadSubject();
  const fromUrl = getInitialNavigation(new URLSearchParams({ session: "url-session" }));
  const fromTab = withTabOpen(
    getInitialNavigation(new URLSearchParams()),
    { kind: "session", sessionId: "tab-session" },
  );

  assert.equal(linkedSessionId(fromUrl), "url-session");
  assert.equal(linkedSessionId(withTabOpen(fromUrl, { kind: "session", sessionId: "tab-session" })), "url-session");
  assert.equal(linkedSessionId(fromTab), null);
  assert.equal(linkedSessionId(getInitialNavigation(new URLSearchParams())), null);
  assert.equal(
    linkedSessionId(getInitialNavigation(new URLSearchParams({ cwd: "/work/project", session: "url-session" }))),
    null,
  );
});

test("withoutCwdParameter drops only the folder from the address (#1879)", async () => {
  const { withoutCwdParameter } = await loadSubject();

  assert.equal(withoutCwdParameter("?cwd=%2Fgone%2Ffolder"), "");
  assert.equal(
    withoutCwdParameter("?cwd=%2Fgone%2Ffolder&sidebar=collapsed"),
    "sidebar=collapsed",
  );
  assert.equal(withoutCwdParameter("?sidebar=collapsed&cwd=%2Fgone"), "sidebar=collapsed");
  assert.equal(withoutCwdParameter("?sidebar=collapsed"), "sidebar=collapsed");
  assert.equal(withoutCwdParameter(""), "");
});
