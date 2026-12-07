Status: not connected

### Design for the later phase

| Ticket status | Jira column |
|---|---|
| `ready` | To Do |
| `running` | In Progress |
| `qc-gate` | In Review (QC) |
| `pr-open`, `stale` | Awaiting Merge |
| `needs-human` | Blocked |
| `merged`, `done` | Done |

1. Add the Atlassian MCP server for the main session only: `claude mcp add --transport http atlassian https://mcp.atlassian.com/v2/mcp`, then authenticate with `/mcp`.
2. For headless sessions, use an Atlassian service account with OAuth client credentials or an API key, as the Atlassian documentation describes.
3. For Jira Server or Data Center, use a community server that supports it, after the user approves it under ground rule 6.
4. Add a `jira_key` field to the ticket template.
5. Replace the body of `board_sync.sh` with: move the Jira issue to the mapped column, and post the gate results as one comment per round.
6. Intake: `/factory:new` may accept a Jira key or a sprint, read the stories through the MCP, and create one ticket per story.
7. The main session stays the only writer to Jira. Subagents never call Jira.
8. `factory/BOARD.md` stays as the local view.
9. Proof: a story in Jira produces a ticket, and the Jira issue moves through every column up to Done.
