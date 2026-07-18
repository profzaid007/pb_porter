import { NextResponse } from "next/server";

import { getRecords } from "@/lib/pocketbase";

export async function POST(request: Request) {
  try {
    const body = (await request.json()) as {
      baseUrl?: string;
      token?: string;
      collection?: string;
    };

    if (!body.baseUrl || !body.token || !body.collection) {
      console.warn("[PB Records API] missing request fields", {
        hasBaseUrl: Boolean(body.baseUrl),
        hasToken: Boolean(body.token),
        collection: body.collection ?? null,
      });
      return NextResponse.json(
        { error: "PocketBase URL, token, and collection are required." },
        { status: 400 },
      );
    }

    console.debug("[PB Records API] fetching records", {
      baseUrl: body.baseUrl,
      collection: body.collection,
    });

    const records = await getRecords(
      {
        baseUrl: body.baseUrl,
        token: body.token,
      },
      body.collection,
    );

    console.debug("[PB Records API] records fetched", {
      collection: body.collection,
      itemCount: records.length,
      sampleKeys: records[0] ? Object.keys(records[0]) : [],
    });

    return NextResponse.json({ items: records });
  } catch (error) {
    console.error("[PB Records API] failed", {
      error: error instanceof Error ? error.message : error,
    });
    return NextResponse.json(
      {
        error: error instanceof Error ? error.message : "Unable to fetch records.",
      },
      { status: 500 },
    );
  }
}
