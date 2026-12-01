import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  serverExternalPackages: ["imapflow"],
  turbopack: {},
  webpack(config, { dev, isServer }) {
    if (dev && !isServer) {
      // A rebuild must not overwrite the Brain script while a preview is reading it.
      const filename = config.output.filename as string;
      config.output.filename = ({ chunk }: { chunk?: { name?: string } }) =>
        chunk?.name === "app/brain/page"
          ? filename.replace("[name]", "[name]-[contenthash]")
          : filename;
      // Keep the shared shell data out of each version of the page script.
      config.optimization.splitChunks = {
        chunks: "all",
        cacheGroups: {
          default: false,
          defaultVendors: false,
          navigationRegistry: {
            test: /[\\/]navigation-shell[\\/]navigation-route-registry\.ts$/,
            name: "navigation-registry",
            enforce: true,
          },
          commandRegistry: {
            test: /[\\/]command-palette[\\/]command-registry\.ts$/,
            name: "command-registry",
            enforce: true,
          },
        },
      };
    }
    return config;
  },
  logging: {
    incomingRequests: {
      ignore: [
        /^\/api\/codexforge\/work-email\/(?:callback|inbox)(?:\?|$)/,
        /^\/api\/codexforge\/chatgpt\/callback\/?(?:\?|$)/,
      ],
    },
  },
};

export default nextConfig;
