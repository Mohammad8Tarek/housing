/** The parts of the program that the Housing server uses too. */
declare namespace bridge {
  interface Answer {
    test?: { total: number; locations: string[] };
    employees?: Record<string, unknown>[];
    errorCode?: string;
    branches?: { name: string; number: string }[];
  }
  class HrClient {
    constructor(
      hr: { url: string; branch?: string; username: string; password: string },
      fetchPage?: (url: URL, init: RequestInit) => Promise<Response>,
    );
    /** HR refused the account; it is not sent again. */
    refused: boolean;
  }
  function answerRequest(
    request: { id: number; kind: string; employeeCode?: string | null },
    openClient: () => HrClient,
    note?: (text: string) => void,
  ): Promise<Answer>;
}
export = bridge;
