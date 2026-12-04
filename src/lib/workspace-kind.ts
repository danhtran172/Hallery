/**
 * A workspace is usually one Notion connection, and its token is how Hallery reads Notion.
 * One started without Notion ("Bắt đầu trên Hallery" on the welcome screen) keeps an empty
 * token: every gallery in it is native — its data in Hallery's own tables — so nothing ever
 * asks Notion anything. Connecting Notion to it later is the ordinary "kết nối lại" step,
 * which simply fills the token in.
 */
export const LOCAL_WORKSPACE_NAME = "Hallery";

export const hasNotion = (workspace: { accessToken: string }): boolean => workspace.accessToken.trim() !== "";
