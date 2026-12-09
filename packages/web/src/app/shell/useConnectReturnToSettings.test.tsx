// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { MemoryRouter, Route, Routes, useLocation } from "react-router";
import { useConnectReturnToSettings } from "./useConnectReturnToSettings.js";

function Where() {
  useConnectReturnToSettings();
  const { pathname, search, hash } = useLocation();
  return <p data-testid="where">{`${pathname}${search}${hash}`}</p>;
}

function at(url: string) {
  cleanup();
  render(
    <MemoryRouter initialEntries={[url]}>
      <Routes>
        <Route path="*" element={<Where />} />
      </Routes>
    </MemoryRouter>,
  );
  return screen.getByTestId("where").textContent;
}

afterEach(cleanup);

describe("a YouTube connect return landing outside Settings", () => {
  it("goes on to the connection card, keeping the result for Settings to show", () => {
    expect(at("/?connected=youtube")).toBe("/settings?connected=youtube#youtube-connection");
    expect(at("/broadcasts?connect_error=access_denied")).toBe("/settings?connect_error=access_denied#youtube-connection");
  });

  it("leaves every other address alone", () => {
    expect(at("/")).toBe("/");
    expect(at("/settings?connected=youtube")).toBe("/settings?connected=youtube");
  });
});
