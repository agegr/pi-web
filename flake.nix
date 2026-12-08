# Pi Web built from source with nix.
#
# The dependency hash in nix/npm-deps-hash is the offline tree of
# package-lock.json, so it moves with every lockfile change: the Nix CI
# workflow refreshes it and commits, or nix/refresh-npm-deps-hash does it
# locally.
{
  description = "Web UI for the pi coding agent";

  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";

  outputs = {
    self,
    nixpkgs,
  }: let
    systems = ["x86_64-linux" "aarch64-linux"];
    forAllSystems = f:
      nixpkgs.lib.genAttrs systems (
        system: f nixpkgs.legacyPackages.${system}
      );
  in {
    packages = forAllSystems (pkgs: {
      default = pkgs.buildNpmPackage {
        pname = "pi-web";
        version = (builtins.fromJSON (builtins.readFile "${self}/package.json")).version;
        src = self;

        npmDepsHash = pkgs.lib.trim (builtins.readFile ./nix/npm-deps-hash);

        # node-pty ships prebuilt linux binaries, so nothing here needs node-gyp
        npmRebuildFlags = ["--ignore-scripts"];

        env.NEXT_TELEMETRY_DISABLED = "1";

        meta.mainProgram = "pi-web";
      };
    });
  };
}