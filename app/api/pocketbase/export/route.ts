import { NextResponse } from "next/server";

import { exportCollection, getCollections } from "@/lib/pocketbase";

export async function POST(request: Request) {
  try {
    const body = (await request.json()) as {
      baseUrl?: string;
      token?: string;
      collection?: string;
    };

    if (!body.baseUrl || !body.token || !body.collection) {
      return NextResponse.json(
        { error: "PocketBase URL, token, and collection are required." },
        { status: 400 },
      );
    }

    const { collections } = await getCollections({
      baseUrl: body.baseUrl,
      token: body.token,
    });

    const selectedCollection = collections.find(
      (c) => c.id === body.collection || c.name === body.collection,
    );

    if (!selectedCollection) {
      return NextResponse.json({ error: "Collection not found." }, { status: 404 });
    }

    const fieldNames = selectedCollection.fields
      .filter((f) => !f.system)
      .map((f) => f.name);

    const { records, totalCount, truncated } = await exportCollection(
      { baseUrl: body.baseUrl, token: body.token },
      selectedCollection.name,
    );

    return NextResponse.json({ fields: fieldNames, records, totalCount, truncated });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Export failed." },
      { status: 500 },
    );
  }
}
