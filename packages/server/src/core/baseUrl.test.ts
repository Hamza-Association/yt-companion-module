import { describe, expect, it } from "vitest";
import type os from "node:os";
import { lanIPv4, phoneBaseUrl, reachableBaseUrl } from "./baseUrl.js";

/** A minimal NetworkInterfaceInfo — only the fields lanIPv4 reads. */
const nic = (address: string, internal = false, name = "eth0") =>
  ({ address, internal, family: "IPv4", name }) as os.NetworkInterfaceInfo & { name: string };

describe("lanIPv4", () => {
  it("prefers a 192.168.x address over a container/VPN one", () => {
    expect(lanIPv4([nic("172.17.0.1"), nic("192.168.1.50")])).toBe("192.168.1.50");
  });

  it("falls back through the private ranges, then to any non-internal IPv4", () => {
    expect(lanIPv4([nic("172.17.0.1"), nic("10.0.0.7")])).toBe("10.0.0.7");
    expect(lanIPv4([nic("100.64.0.3")])).toBe("100.64.0.3");
  });

  it("skips container and VM bridges, whatever their range (review of #108)", () => {
    expect(lanIPv4([nic("10.88.0.1", false, "podman0"), nic("10.0.0.23", false, "enp3s0")])).toBe("10.0.0.23");
    expect(lanIPv4([nic("10.0.0.23", false, "wlan0"), nic("192.168.122.1", false, "virbr0")])).toBe("10.0.0.23");
    expect(lanIPv4([nic("172.18.0.1", false, "br-3f2a"), nic("172.17.0.1", false, "docker0")])).toBeNull();
  });

  it("uses a VPN address only when there is no real interface", () => {
    expect(lanIPv4([nic("100.64.0.3", false, "tailscale0"), nic("10.0.0.23", false, "eth0")])).toBe("10.0.0.23");
    expect(lanIPv4([nic("100.64.0.3", false, "tailscale0")])).toBe("100.64.0.3");
  });

  it("ignores loopback interfaces and reports none when that is all there is", () => {
    expect(lanIPv4([nic("127.0.0.1", true)])).toBeNull();
  });
});

describe("phoneBaseUrl", () => {
  const lan = () => "192.168.1.50";

  it("never builds a phone link from a host name Companion sent: only a reachable IP literal is kept (review of #108)", () => {
    const at = (host: string) => phoneBaseUrl({ publicBaseUrl: "", protocol: "http", host }, lan);
    // companion.hamzacami.org resolves to 127.0.0.1: the phone would open itself.
    expect(at("companion.hamzacami.org:8080")).toBe("http://192.168.1.50:8080");
    // A forged Host header cannot steer the link somewhere else.
    expect(at("evil.example")).toBe("http://192.168.1.50");
    for (const loop of ["127.1.2.3:8080", "[::ffff:127.0.0.1]:8080", "localhost.:8080", "[fe80::1]:8080", "169.254.10.2:8080", "0.0.0.0:8080"]) {
      expect(at(loop)).toBe("http://192.168.1.50:8080");
    }
    expect(at("10.0.0.23:8080")).toBe("http://10.0.0.23:8080");
    expect(at("[2001:db8::5]:8080")).toBe("http://[2001:db8::5]:8080");
  });

  it("puts PUBLIC_ORIGIN above the Public base URL, which any operator may set (review of #108)", () => {
    expect(
      phoneBaseUrl(
        { publicBaseUrl: "https://elsewhere.example", publicOrigin: "https://live.example.org", protocol: "http", host: "10.0.0.2" },
        lan,
      ),
    ).toBe("https://live.example.org");
  });

  it("uses an explicit public base URL above everything, trimming a trailing slash", () => {
    const base = phoneBaseUrl(
      { publicBaseUrl: "https://studio.tail1234.ts.net/", protocol: "http", host: "10.0.0.2:8080" },
      lan,
    );
    expect(base).toBe("https://studio.tail1234.ts.net");
  });

  it("keeps the host Companion reached us on — the plain same-network case needs no config", () => {
    const base = phoneBaseUrl(
      { publicBaseUrl: "", protocol: "http", host: "192.168.1.50:8080" },
      lan,
    );
    expect(base).toBe("http://192.168.1.50:8080");
  });

  it("swaps a loopback host for the LAN IP, keeping the port", () => {
    expect(phoneBaseUrl({ publicBaseUrl: "", protocol: "http", host: "localhost:8080" }, lan)).toBe(
      "http://192.168.1.50:8080",
    );
    expect(phoneBaseUrl({ publicBaseUrl: "", protocol: "http", host: "127.0.0.1:8080" }, lan)).toBe(
      "http://192.168.1.50:8080",
    );
    expect(phoneBaseUrl({ publicBaseUrl: "", protocol: "http", host: "[::1]:8080" }, lan)).toBe(
      "http://192.168.1.50:8080",
    );
  });

  it("reports no usable base when the host is loopback and there is no LAN IP", () => {
    expect(
      phoneBaseUrl({ publicBaseUrl: "", protocol: "http", host: "localhost:8080" }, () => null),
    ).toBeNull();
  });

  it("uses PUBLIC_ORIGIN when no Public base URL is set, above the host Companion called (QA CMP-07)", () => {
    expect(
      phoneBaseUrl(
        { publicBaseUrl: "", publicOrigin: "https://yt.example.org", protocol: "http", host: "host.containers.internal:18281" },
        lan,
      ),
    ).toBe("https://yt.example.org");
    expect(
      phoneBaseUrl(
        { publicBaseUrl: "http://studio.ts.net:8080", publicOrigin: "https://yt.example.org", protocol: "http", host: "x" },
        lan,
      ),
    ).toBe("https://yt.example.org");
  });

  it("never hands a phone a container-only host name: Companion in podman or docker gets the LAN IP (QA CMP-07)", () => {
    // Companion in a container calls the app on a name only containers resolve. The push link was
    // http://host.containers.internal:18281/fill?..., which no phone can open.
    for (const name of ["host.containers.internal", "host.docker.internal", "gateway.docker.internal", "HOST.CONTAINERS.INTERNAL"]) {
      expect(phoneBaseUrl({ publicBaseUrl: "", protocol: "http", host: `${name}:18281` }, lan)).toBe(
        "http://192.168.1.50:18281",
      );
    }
    expect(
      phoneBaseUrl({ publicBaseUrl: "", protocol: "http", host: "host.containers.internal:18281" }, () => null),
    ).toBeNull();
  });

  it("handles a host with no port", () => {
    expect(phoneBaseUrl({ publicBaseUrl: "", protocol: "http", host: "localhost" }, lan)).toBe(
      "http://192.168.1.50",
    );
    expect(phoneBaseUrl({ publicBaseUrl: "", protocol: "http", host: undefined }, lan)).toBe(
      "http://192.168.1.50",
    );
  });
});

// Spec 7.1: the dashboard builds fill links from this and shows it for Companion setup, so it has
// to say where the address came from, and never offer localhost as if it worked elsewhere.
describe("reachableBaseUrl", () => {
  const lan = () => "192.168.1.50";
  const base = { publicBaseUrl: "", publicOrigin: "", protocol: "http" };

  it("puts PUBLIC_ORIGIN first, then the Public base URL", () => {
    expect(
      reachableBaseUrl(
        { ...base, publicBaseUrl: "https://studio.ts.net/", publicOrigin: "https://live.example.org", host: "x" },
        lan,
      ),
    ).toMatchObject({ url: "https://live.example.org", source: "public-origin" });
    expect(
      reachableBaseUrl({ ...base, publicBaseUrl: "https://studio.ts.net/", host: "x" }, lan),
    ).toMatchObject({ url: "https://studio.ts.net", source: "public-base-url" });
    expect(
      reachableBaseUrl({ ...base, publicOrigin: "https://live.example.org", host: "10.0.0.2:8080" }, lan),
    ).toMatchObject({ url: "https://live.example.org", source: "public-origin" });
  });

  it("keeps the host the request reached when it is not loopback, scheme untouched", () => {
    expect(reachableBaseUrl({ ...base, host: "192.168.1.20:8080" }, lan)).toMatchObject({
      url: "http://192.168.1.20:8080",
      source: "request-host",
    });
  });

  it("names the LAN address when the request came over loopback (the desktop window)", () => {
    expect(reachableBaseUrl({ ...base, host: "localhost:8080" }, lan)).toMatchObject({
      url: "http://192.168.1.50:8080",
      source: "lan-address",
    });
  });

  it("offers nothing, not localhost, when only loopback answers", () => {
    expect(reachableBaseUrl({ ...base, host: "127.0.0.1:8080" }, () => null)).toEqual({
      url: null,
      source: null,
      companion: { url: null, source: null },
    });
  });

  // Review item 16. The Public base URL is a phone's address (a Tailscale name, a proxy) and it
  // ranks first for fill links. Companion sits on the desk next to the server; handing it the
  // phone's address points the deck at a route it may not have.
  describe("the Companion-facing address", () => {
    const tailscale = "https://studio.tail1234.ts.net/";

    it("never offers the Public base URL to Companion, while the phone link keeps it", () => {
      expect(reachableBaseUrl({ ...base, publicBaseUrl: tailscale, host: "192.168.1.20:8080" }, lan)).toEqual({
        url: "https://studio.tail1234.ts.net",
        source: "public-base-url",
        companion: { url: "http://192.168.1.20:8080", source: "request-host" },
      });
    });

    it("falls to the LAN address for Companion when the request came over loopback", () => {
      expect(
        reachableBaseUrl({ ...base, publicBaseUrl: tailscale, host: "localhost:8080" }, lan).companion,
      ).toEqual({ url: "http://192.168.1.50:8080", source: "lan-address" });
    });

    it("keeps PUBLIC_ORIGIN for Companion on a hosted install — that is where everyone reaches it", () => {
      expect(
        reachableBaseUrl(
          { ...base, publicBaseUrl: tailscale, publicOrigin: "https://live.example.org", host: "10.0.0.2:8080" },
          lan,
        ).companion,
      ).toEqual({ url: "https://live.example.org", source: "public-origin" });
    });

    it("offers Companion nothing, not localhost, when only loopback answers", () => {
      expect(
        reachableBaseUrl({ ...base, publicBaseUrl: tailscale, host: "127.0.0.1:8080" }, () => null).companion,
      ).toEqual({ url: null, source: null });
    });

    // Second review of #85. A dashboard opened over the phone's route (the Tailscale name reached
    // directly) arrives with that name as its host. Offering it to Companion is the same mistake
    // as offering the Public base URL itself, so it is treated as loopback is: the LAN address.
    it("gives Companion the LAN address when the request came in on the Public base URL's host", () => {
      expect(
        reachableBaseUrl({ ...base, publicBaseUrl: tailscale, host: "studio.tail1234.ts.net:8080" }, lan),
      ).toEqual({
        url: "https://studio.tail1234.ts.net",
        source: "public-base-url",
        companion: { url: "http://192.168.1.50:8080", source: "lan-address" },
      });
    });

    it("matches that host whatever its case, and with no port", () => {
      expect(
        reachableBaseUrl({ ...base, publicBaseUrl: tailscale, host: "Studio.Tail1234.TS.net:8080" }, lan)
          .companion,
      ).toEqual({ url: "http://192.168.1.50:8080", source: "lan-address" });
      expect(
        reachableBaseUrl({ ...base, publicBaseUrl: tailscale, host: "studio.tail1234.ts.net" }, lan).companion,
      ).toEqual({ url: "http://192.168.1.50", source: "lan-address" });
    });

    it("offers Companion nothing, not the phone's route, when there is no LAN address", () => {
      expect(
        reachableBaseUrl({ ...base, publicBaseUrl: tailscale, host: "studio.tail1234.ts.net:8080" }, () => null)
          .companion,
      ).toEqual({ url: null, source: null });
    });

    it("keeps any other request host for Companion, and copes with a Public base URL that is not a URL", () => {
      expect(
        reachableBaseUrl({ ...base, publicBaseUrl: tailscale, host: "other.tail1234.ts.net:8080" }, lan)
          .companion,
      ).toEqual({ url: "http://other.tail1234.ts.net:8080", source: "request-host" });
      expect(
        reachableBaseUrl({ ...base, publicBaseUrl: "not a url", host: "192.168.1.20:8080" }, lan).companion,
      ).toEqual({ url: "http://192.168.1.20:8080", source: "request-host" });
    });

    it("is the same address as the phone's when no Public base URL is set", () => {
      const info = reachableBaseUrl({ ...base, host: "192.168.1.20:8080" }, lan);
      expect(info.companion).toEqual({ url: info.url, source: info.source });
    });
  });

  it("gives phoneBaseUrl the same answer it always gave", () => {
    const opts = { publicBaseUrl: "", protocol: "http", host: "localhost:8080" };
    expect(phoneBaseUrl(opts, lan)).toBe(reachableBaseUrl({ ...opts, publicOrigin: "" }, lan).url);
  });
});
