// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";
import {
  applyProjectIcon,
  CLEAR_ATTR,
  collectRenderedProjects,
  decorateProjectControl,
  decorateProjectMenu,
  decorateSidebarProjects,
  findNoProjectMenuItem,
  findProjectOnChange,
  HIDDEN_ATTR,
  ICON_ATTR,
  indexProjects,
  matchProject,
} from "./decorateProjectPicker";

const projects = [
  { id: "proj_a", name: "ExampleDotCa", dataUri: "data:image/png;base64,aaa" },
  { id: "proj_p", name: "Personal", dataUri: null },
];

beforeEach(() => {
  document.body.innerHTML = "";
});

describe("matchProject", () => {
  it("matches a project name and ignores host chrome labels", () => {
    expect(matchProject("ExampleDotCa", projects)?.id).toBe("proj_a");
    expect(matchProject("New project", projects)).toBeNull();
    expect(matchProject("Don't work in a project", projects)).toBeNull();
    expect(matchProject("ExampleDotCa", indexProjects(projects))?.id).toBe(
      "proj_a",
    );
  });
});

describe("applyProjectIcon", () => {
  it("leaves an icon served from this server's own address in place", () => {
    const project = {
      id: "proj_a",
      name: "ExampleDotCa",
      dataUri: "/api/v1/plugins/t3sidebar/http/icon?projectId=proj_a&v=1",
    };
    const host = document.createElement("span");
    document.body.append(host);
    applyProjectIcon(host, project);
    const icon = host.querySelector(`[${ICON_ATTR}]`);

    applyProjectIcon(host, project);
    expect(host.querySelector(`[${ICON_ATTR}]`)).toBe(icon);

    applyProjectIcon(host, { ...project, dataUri: `${project.dataUri}2` });
    expect(host.querySelector(`[${ICON_ATTR}]`)).not.toBe(icon);
  });
});

describe("decorateProjectControl", () => {
  it("puts the clear control inside the trigger, left of the icon", () => {
    const control = document.createElement("button");
    control.setAttribute("data-promptbox-project-control", "");
    const row = document.createElement("span");
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    const label = document.createElement("span");
    label.setAttribute("data-promptbox-full-label", "");
    label.textContent = "ExampleDotCa";
    row.append(svg, label);
    control.append(row);
    document.body.append(control);

    decorateProjectControl(control, projects);
    const clear = control.querySelector(`[${CLEAR_ATTR}]`);
    const icon = control.querySelector(`[${ICON_ATTR}]`);
    expect(clear).toBeInstanceOf(HTMLElement);
    expect(control.contains(clear)).toBe(true);
    expect(clear?.nextElementSibling).toBe(icon);

    label.textContent = "No project";
    decorateProjectControl(control, projects);
    expect(control.querySelector(`[${CLEAR_ATTR}]`)).toBeNull();
  });

  it("finds the host picker onChange on a React fiber", () => {
    const control = document.createElement("button");
    const onChange = (value: string | null) => value;
    Object.defineProperty(control, "__reactFiber$test", {
      value: {
        memoizedProps: { children: "trigger" },
        return: {
          memoizedProps: { onChange, projects: [{ id: "p" }] },
        },
      },
    });
    expect(findProjectOnChange(control)).toBe(onChange);
  });

  it("finds the host Don't work in a project row", () => {
    const item = document.createElement("div");
    item.setAttribute("role", "menuitem");
    item.textContent = "Don't work in a project";
    document.body.append(item);
    expect(findNoProjectMenuItem()?.textContent).toMatch(/don't work/i);
  });

  it("replaces the folder glyph on the closed trigger", () => {
    const control = document.createElement("button");
    control.setAttribute("data-promptbox-project-control", "");
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    const label = document.createElement("span");
    label.setAttribute("data-promptbox-full-label", "");
    label.textContent = "ExampleDotCa";
    control.append(svg, label);
    document.body.append(control);

    decorateProjectControl(control, projects);
    expect(svg.getAttribute(HIDDEN_ATTR)).toBe("");
    const icon = control.querySelector(`[${ICON_ATTR}]`);
    expect(icon).toBeInstanceOf(HTMLImageElement);
    expect((icon as HTMLImageElement).src).toContain("data:image/png");
  });
});

describe("decorateProjectMenu", () => {
  it("adds a letter badge when a project has no favicon", () => {
    const item = document.createElement("div");
    item.setAttribute("role", "menuitem");
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    item.append(svg, document.createTextNode("Personal"));
    document.body.append(item);

    decorateProjectMenu(document, projects);
    const badge = item.querySelector(`[${ICON_ATTR}]`);
    expect(badge?.textContent).toBe("P");
  });
});

describe("decorateSidebarProjects", () => {
  it("puts the project icon before the default sidebar name without hiding the chevron", () => {
    const item = document.createElement("div");
    item.setAttribute("data-sidebar-sticky-project-item", "");
    const row = document.createElement("span");
    const label = document.createElement("span");
    label.setAttribute("title", "ExampleDotCa");
    label.textContent = "ExampleDotCa";
    const chevron = document.createElement("button");
    chevron.setAttribute("aria-label", "Collapse ExampleDotCa section");
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    chevron.append(svg);
    row.append(label, chevron);
    item.append(row);
    document.body.append(item);

    decorateSidebarProjects(document, projects);
    const icon = item.querySelector(`[${ICON_ATTR}]`);
    expect(icon).toBeInstanceOf(HTMLImageElement);
    expect(icon?.nextElementSibling).toBe(label);
    expect(svg.getAttribute(HIDDEN_ATTR)).toBeNull();
  });
});

describe("applyProjectIcon", () => {
  it("does not insert a second icon for the same project", () => {
    const host = document.createElement("div");
    host.append(document.createElementNS("http://www.w3.org/2000/svg", "svg"));
    applyProjectIcon(host, projects[1]!);
    applyProjectIcon(host, projects[1]!);
    expect(host.querySelectorAll(`[${ICON_ATTR}]`)).toHaveLength(1);
  });

  it("upgrades a letter badge when the image finishes loading", () => {
    const host = document.createElement("div");
    host.append(document.createElementNS("http://www.w3.org/2000/svg", "svg"));
    applyProjectIcon(host, projects[1]!);
    applyProjectIcon(host, {
      ...projects[1]!,
      dataUri: "data:image/png;base64,personal",
    });
    expect(host.querySelectorAll(`[${ICON_ATTR}]`)).toHaveLength(1);
    expect(host.querySelector(`[${ICON_ATTR}]`)).toBeInstanceOf(
      HTMLImageElement,
    );
  });
});

describe("collectRenderedProjects", () => {
  it("returns only projects represented in the current interface", () => {
    const control = document.createElement("button");
    control.setAttribute("data-promptbox-project-control", "");
    const label = document.createElement("span");
    label.setAttribute("data-promptbox-full-label", "");
    label.textContent = "ExampleDotCa";
    control.append(label);
    document.body.append(control);

    expect(
      collectRenderedProjects(document, projects).map((row) => row.id),
    ).toEqual(["proj_a"]);
  });

  it("still discovers a menu project after inserting its temporary initial", () => {
    const item = document.createElement("div");
    item.setAttribute("role", "menuitem");
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    item.append(svg, document.createTextNode("ExampleDotCa"));
    document.body.append(item);

    const pending = projects.map((project) => ({ ...project, dataUri: null }));
    decorateProjectMenu(document, pending);

    expect(item.querySelector(`[${ICON_ATTR}]`)?.textContent).toBe("E");
    expect(
      collectRenderedProjects(document, pending).map((row) => row.id),
    ).toEqual(["proj_a"]);

    decorateProjectMenu(document, projects);
    const loadedIcon = item.querySelector(`[${ICON_ATTR}]`);
    expect(loadedIcon).toBeInstanceOf(HTMLImageElement);
    expect(item.firstElementChild).toBe(loadedIcon);
  });
});
