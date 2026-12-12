import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";
import { computed, effectScope, reactive, ref, watch } from "vue";
import { hasPluginInstallLink } from "../src/utils/pluginInstallLink.mjs";

const source = readFileSync(
  new URL("../src/views/extension/useExtensionPage.js", import.meta.url),
  "utf8",
);
const ast = ts.createSourceFile(
  "useExtensionPage.js",
  source,
  ts.ScriptTarget.Latest,
);
const definition = ast.statements.find(ts.isVariableStatement);
const composable = new vm.Script(
  `${definition.getText(ast).replace(/^export /, "")}\nuseExtensionPage()`,
);

function loadPage(t) {
  const requests = [];
  const saves = [];
  const scope = effectScope();
  t.after(() => scope.stop());
  const page = scope.run(() =>
    composable.runInNewContext({
      computed,
      reactive,
      ref,
      watch,
      onMounted: () => {},
      onUnmounted: () => {},
      window: new EventTarget(),
      useCommonStore: () => ({}),
      useI18n: () => ({ t: (key) => key }),
      useModuleI18n: () => ({ tm: (key) => key }),
      usePluginI18n: () => ({ categoryName: (key) => key }),
      useRouter: () => ({}),
      useRoute: () => ({ meta: {}, query: {} }),
      hasPluginInstallLink,
      buildSearchQuery: () => null,
      normalizeStr: (text) => text,
      toPinyinText: (text) => text,
      toInitials: (text) => text,
      resolveErrorMessage: (error, fallback) => error.message || fallback,
      pluginSidebarState: {},
      pluginApi: {
        config: (name) =>
          new Promise((resolve, reject) =>
            requests.push({ name, resolve, reject }),
          ),
        list: async () => ({ data: { data: [] } }),
        updateConfig: async (name, config) => {
          saves.push({ name, config });
          return { data: { status: "ok" } };
        },
      },
    }),
  );
  return { page, requests, saves };
}

function configResponse(value) {
  return { data: { status: "ok", data: { metadata: {}, config: { value } } } };
}

test("blocks saving during loading and ignores a previous plugin's response", async (t) => {
  const { page, requests, saves } = loadPage(t);
  const oldLoad = page.openExtensionConfig("first");
  const currentLoad = page.openExtensionConfig("second");

  requests[0].resolve(configResponse("old"));
  await oldLoad;
  assert.equal(page.configLoading.value, true);
  assert.equal(page.extension_config.metadata, null);
  assert.equal(page.canSaveConfig.value, false);
  await page.updateConfig();
  assert.deepEqual(saves, []);

  requests[1].resolve(configResponse("current"));
  await currentLoad;
  assert.equal(page.canSaveConfig.value, true);
  await page.updateConfig();
  assert.deepEqual(saves, [{ name: "second", config: { value: "current" } }]);
});

test("a same-plugin reopen supersedes an earlier request even if it fails last", async (t) => {
  const { page, requests } = loadPage(t);
  const oldLoad = page.openExtensionConfig("same");
  page.configDialog.value = false;
  const currentLoad = page.openExtensionConfig("same");
  requests[1].resolve(configResponse("current"));
  await currentLoad;
  requests[0].reject(new Error("stale failure"));
  await oldLoad;

  assert.equal(requests[0].name, requests[1].name);
  assert.equal(page.configLoadError.value, "");
  assert.equal(page.canSaveConfig.value, true);
  assert.equal(page.extension_config.config.value, "current");
});

test("a failed configuration read keeps saving disabled", async (t) => {
  const { page, requests, saves } = loadPage(t);
  const load = page.openExtensionConfig("failed");
  requests[0].resolve({
    data: { status: "error", message: "Cannot load configuration" },
  });
  await load;

  assert.equal(page.configLoading.value, false);
  assert.equal(page.configLoadError.value, "Cannot load configuration");
  assert.equal(page.canSaveConfig.value, false);
  await page.updateConfig();
  assert.deepEqual(saves, []);
});
