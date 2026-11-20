import { expect, test } from "@playwright/test";

const siteBasePath = (process.env.SITE_BASE_PATH ?? "").trim().split("/").filter(Boolean).join("/");

function sitePath(pathname) {
  const relativePath = pathname.replace(/^\/+/, "");
  return siteBasePath ? `/${siteBasePath}/${relativePath}` : `/${relativePath}`;
}

const nations = sitePath("/nations/");
const nation = sitePath("/nations/nat-yin/");
const regions = sitePath("/nations/nat-yin/region/");
const yongle = sitePath("/nations/nat-yin/region/yongle/");
const qianyuan = sitePath("/nations/nat-yin/region/qianyuan/");
const search = sitePath("/search/");

async function expectRoute(page, pathname, hash = "") {
  await expect(page).toHaveURL((url) => url.pathname === pathname && url.hash === hash);
  await page.waitForLoadState("load");
  await expect(page.locator("h1")).toBeVisible();
}

async function follow(page, pathname, selector = ".page-main") {
  await page.locator(`${selector} a[href="${pathname}"]`).first().click();
  await expectRoute(page, pathname);
}

async function descend(page, deepest = regions) {
  await page.goto(nations);
  await expectRoute(page, nations);
  await follow(page, nation);
  await follow(page, regions);
  if (deepest === yongle) await follow(page, yongle);
}

async function backTo(page, pathname, hash = "") {
  await page.goBack();
  await expectRoute(page, pathname, hash);
}

async function forwardTo(page, pathname, hash = "") {
  await page.goForward();
  await expectRoute(page, pathname, hash);
}

for (const legacy of [false, true]) {
  test.describe(legacy ? "hierarchical navigation with History API fallback" : "hierarchical navigation", () => {
    test.beforeEach(async ({ page }) => {
      await page.addInitScript((disableNavigation) => {
        if (disableNavigation) {
          Object.defineProperty(window, "navigation", { value: undefined, configurable: true });
        }
        try {
          localStorage.setItem("world-library-motion", "off");
        } catch {
          // The external-origin fixture does not require access to browser storage.
        }
      }, legacy);
    });

    test("returning to a visited parent reuses its history entry and preserves Forward", async ({ page }) => {
      await descend(page);
      await follow(page, nation, ".breadcrumbs");

      await backTo(page, nations);
      await forwardTo(page, nation);
      await forwardTo(page, regions);
    });

    test("two parent activations in the same task cannot skip past that parent", async ({ page }) => {
      await descend(page);
      await page.locator(`.breadcrumbs a[href="${nation}"]`).evaluate((link) => {
        link.click();
        link.click();
      });
      await expectRoute(page, nation);

      await backTo(page, nations);
      await forwardTo(page, nation);
      await forwardTo(page, regions);
    });

    test("a distant ancestor can skip several child entries", async ({ page }) => {
      await descend(page, yongle);
      await follow(page, nation, ".breadcrumbs");

      await backTo(page, nations);
      await forwardTo(page, nation);
      await forwardTo(page, regions);
      await forwardTo(page, yongle);
    });

    test("siblings and revisits to a sibling remain separate history entries", async ({ page }) => {
      await descend(page, yongle);
      await follow(page, qianyuan, ".article-navigation");
      await follow(page, yongle, ".article-navigation");

      await backTo(page, qianyuan);
      await backTo(page, yongle);
      await backTo(page, regions);
    });

    test("returning to an ancestor also skips intervening siblings", async ({ page }) => {
      await descend(page, yongle);
      await follow(page, qianyuan, ".article-navigation");
      await follow(page, nation, ".breadcrumbs");

      await backTo(page, nations);
    });

    test("a new descent after returning to a parent replaces the old Forward branch", async ({ page }) => {
      await descend(page, yongle);
      await follow(page, regions, ".breadcrumbs");
      await follow(page, qianyuan);

      await backTo(page, regions);
      await forwardTo(page, qianyuan);
      await page.goForward();
      await expectRoute(page, qianyuan);
    });

    test("reload preserves the ability to return to an already visited ancestor", async ({ page }) => {
      await descend(page);
      await page.reload();
      await expectRoute(page, regions);
      await follow(page, nation, ".breadcrumbs");

      await backTo(page, nations);
    });

    test("in-page anchors retain native Back and Forward behavior", async ({ page }) => {
      await descend(page);
      await page.locator("a.skip-link").focus();
      await page.keyboard.press("Enter");
      await expectRoute(page, regions, "#main-content");

      await backTo(page, regions);
      await forwardTo(page, regions, "#main-content");
      await backTo(page, regions);
      await backTo(page, nation);
    });

    test("an external deep link returns directly to its external source", async ({ page, baseURL }) => {
      const externalURL = "https://navigation-origin.test/reading-list";
      const destination = new URL(regions, baseURL).href;
      await page.route("https://navigation-origin.test/**", (route) => route.fulfill({
        contentType: "text/html; charset=utf-8",
        body: `<h1>External reading list</h1><a href="${destination}">Open the region directory</a>`,
      }));
      await page.goto(externalURL);
      await page.getByRole("link", { name: "Open the region directory" }).click();
      await expectRoute(page, regions);

      await page.goBack();
      await expect(page).toHaveURL(externalURL);
      await expect(page.getByRole("heading", { name: "External reading list" })).toBeVisible();
    });

    test("an unvisited parent uses an ordinary link without creating ancestors", async ({ page }) => {
      await page.goto(regions);
      await expectRoute(page, regions);
      await follow(page, nation, ".breadcrumbs");

      await backTo(page, regions);
      await forwardTo(page, nation);
    });

    for (const suffix of ["?reader=explicit", "#main-content"]) {
      test(`an explicit ancestor destination preserves ${suffix}`, async ({ page, baseURL }) => {
        await descend(page);
        const destination = `${nation}${suffix}`;
        await page.locator(`.breadcrumbs a[href="${nation}"]`).evaluate((link, href) => {
          link.setAttribute("href", href);
        }, destination);
        await page.locator(`.breadcrumbs a[href="${destination}"]`).click();
        await expect(page).toHaveURL(new URL(destination, baseURL).href);
        await expectRoute(page, nation, suffix.startsWith("#") ? suffix : "");

        await backTo(page, regions);
      });
    }

    test("search URL replacement preserves unrelated history state", async ({ page }) => {
      await page.goto(search);
      const input = page.locator("[data-search-input]");
      await expect(input).toBeEnabled();
      await page.evaluate(() => history.replaceState({
        ...history.state,
        preservedTestState: { source: "another-page-feature" },
      }, "", location.href));
      await input.fill("卡夏");
      await expect(page).toHaveURL((url) => url.pathname === search && url.searchParams.get("q") === "卡夏");
      await expect(page.locator("[data-search-count]")).toHaveText("1 RESULTS");
      expect(await page.evaluate(() => history.state?.preservedTestState)).toEqual({
        source: "another-page-feature",
      });
    });

    if (legacy) {
      test("unavailable session storage falls back to ordinary links and browser Back", async ({ page }) => {
        await page.addInitScript(() => Object.defineProperty(window, "sessionStorage", {
          configurable: true,
          get() { throw new DOMException("Storage access denied", "SecurityError"); },
        }));
        await descend(page);
        await follow(page, nation, ".breadcrumbs");

        await backTo(page, regions);
        await backTo(page, nation);
        await backTo(page, nations);
      });

      test("an untracked history push cannot cause a guessed ancestor offset", async ({ page }) => {
        await descend(page);
        await page.evaluate(() => {
          const url = new URL(location.href);
          url.searchParams.set("untracked", "1");
          history.pushState({}, "", url);
        });
        await expect(page).toHaveURL((url) => url.searchParams.get("untracked") === "1");
        await follow(page, nation, ".breadcrumbs");

        await backTo(page, regions);
        await expect(page).toHaveURL((url) => url.searchParams.get("untracked") === "1");
        await backTo(page, regions);
        await expect(page).toHaveURL((url) => url.search === "");
        await backTo(page, nation);
      });

      test("an untracked fragment falls back without guessing an ancestor offset", async ({ page }) => {
        await descend(page);
        await page.evaluate(() => { location.hash = "main-content"; });
        await expectRoute(page, regions, "#main-content");
        await follow(page, nation, ".breadcrumbs");

        await backTo(page, regions, "#main-content");
        await backTo(page, regions);
        await backTo(page, nation);
      });
    }

    test("a parent link opened in a new tab leaves the source history unchanged", async ({ page }) => {
      await descend(page);
      const link = page.locator(`.breadcrumbs a[href="${nation}"]`);
      await link.evaluate((element) => element.setAttribute("target", "_blank"));
      const popupPromise = page.waitForEvent("popup");
      await link.click();
      const popup = await popupPromise;
      await expectRoute(popup, nation);
      await expectRoute(page, regions);
      await popup.close();

      await backTo(page, nation);
      await backTo(page, nations);
    });

    test("a modified parent click keeps the browser's new-tab behavior", async ({ page }, testInfo) => {
      test.skip(testInfo.project.name === "mobile", "Keyboard modifiers are a desktop interaction.");
      await descend(page);
      const popupPromise = page.context().waitForEvent("page");
      await page.locator(`.breadcrumbs a[href="${nation}"]`).click({ modifiers: ["ControlOrMeta"] });
      const popup = await popupPromise;
      await expectRoute(popup, nation);
      await expectRoute(page, regions);
      await popup.close();

      await backTo(page, nation);
      await backTo(page, nations);
    });
  });
}

test.describe("hierarchical navigation without JavaScript", () => {
  test.use({ javaScriptEnabled: false });

  test("real links and browser history remain usable without enhancement", async ({ page }) => {
    await descend(page);
    await follow(page, nation, ".breadcrumbs");

    await backTo(page, regions);
    await backTo(page, nation);
    await backTo(page, nations);
  });
});
