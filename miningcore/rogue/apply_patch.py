import sys, pathlib
p = pathlib.Path(sys.argv[1]); s = p.read_text()
old_auth = "context.IsAuthorized = await manager.ValidateAddressAsync(minerName, ct);"
old_miner = "context.Miner = minerName;"
old_worker = "var workerName = split?.Skip(1).FirstOrDefault()?.Trim() ?? string.Empty;"
assert old_auth in s and old_miner in s and old_worker in s, "EquihashPool.cs layout changed; patch needs review"
# F2Pool-style names: rogueinfra3.860.173 -> miner "rogueinfra3", worker "860.173"
s = s.replace(old_worker, 'var workerName = split?.Length > 1 ? string.Join(".", split.Skip(1)).Trim() : string.Empty;', 1)
s = s.replace(old_auth, "context.IsAuthorized = await RoguePortalAuth.IsAuthorizedAsync(minerName, ct);", 1)
s = s.replace(old_miner, "context.Miner = RoguePortalAuth.Normalize(minerName);", 1)
p.write_text(s); print("patched", p)
