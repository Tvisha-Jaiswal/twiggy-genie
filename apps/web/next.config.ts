import type { NextConfig } from "next";

function parseImageHosts(): string[] {
  const raw = process.env.IMAGE_HOSTS;
  if (!raw) return [];
  return raw
    .split(",")
    .map((host) => host.trim().toLowerCase())
    .filter((host) => host.length > 0 && host !== "*");
}

const allowedHosts = parseImageHosts();

const nextConfig: NextConfig = {
  images: {
    remotePatterns: allowedHosts.map((hostname) => ({
      protocol: "https" as const,
      hostname,
    })),
  },
};

export default nextConfig;
