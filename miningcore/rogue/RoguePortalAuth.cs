// Rogue Infrastructure: username mining. Stratum login is "<account>.<worker>"; <account> must be an
// active mining account in the portal (portal maps it to a payout wallet and fee tier).
using System;
using System.Collections.Concurrent;
using System.Net.Http;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;

namespace Miningcore.Blockchain.Equihash;

public static class RoguePortalAuth
{
    private static readonly HttpClient http = new() { Timeout = TimeSpan.FromSeconds(3) };
    private static readonly ConcurrentDictionary<string, (bool ok, DateTime at)> cache = new();
    private static readonly string url = Environment.GetEnvironmentVariable("ROGUE_PORTAL_AUTH_URL") ?? "http://127.0.0.1:8091/internal/stratum-auth";
    private static readonly Regex valid = new("^[a-z0-9][a-z0-9_-]{2,31}$", RegexOptions.Compiled);

    public static string Normalize(string name) => name?.Trim().ToLowerInvariant();

    public static async Task<bool> IsAuthorizedAsync(string account, CancellationToken ct)
    {
        account = Normalize(account);
        if(string.IsNullOrEmpty(account) || !valid.IsMatch(account))
            return false;

        var hit = cache.TryGetValue(account, out var c);
        if(hit && DateTime.UtcNow - c.at < TimeSpan.FromSeconds(c.ok ? 300 : 30))
            return c.ok;

        try
        {
            using var resp = await http.GetAsync(url + "?user=" + Uri.EscapeDataString(account), ct);
            var ok = resp.IsSuccessStatusCode;
            cache[account] = (ok, DateTime.UtcNow);
            return ok;
        }
        catch
        {
            // portal unreachable: keep previously authorized accounts mining, reject unknown ones
            return hit && c.ok;
        }
    }
}
