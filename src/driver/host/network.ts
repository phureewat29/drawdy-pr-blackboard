import { HOSTS, type Fetch } from "../../lib/github/github.ts";

export const JSDELIVR = "https://cdn.jsdelivr.net/npm/";

/** What PR Blackboard may request, as the README's Privacy section says: GitHub's API and raw files, and the parser's files on jsDelivr. manifest.json's `network` declares the same list, and Drawdy holds the extension to it. */
export const NETWORK = [...Object.values(HOSTS), JSDELIVR];

/** The one function that reaches the network, for every request PR Blackboard makes: any other URL is refused. */
export const fetchGithubOrJsdelivr: Fetch = (url, init) => (NETWORK.some((prefix) => url.startsWith(prefix)) ? fetch(url, init) : Promise.reject(new Error(`PR Blackboard requests only GitHub and jsDelivr, not ${url}`)));
