import type { Span } from "dnd-timeline";
import { type Dispatch, type MutableRefObject, type SetStateAction, useCallback, useEffect } from "react";
import {
	clampFocusToDepth,
	DEFAULT_AUTO_ZOOM_DEPTH,
	DEFAULT_ZOOM_DEPTH,
	type EditorEffectSection,
	type ZoomDepth,
	type ZoomFocus,
	type ZoomMode,
	type ZoomRegion,
} from "../types";
import { getZoomFocusSpace } from "../videoPlayback/focusUtils";

interface UseZoomRegionCommandsParams {
	setSelectedClipId: Dispatch<SetStateAction<string | null>>;
	setZoomRegions: Dispatch<SetStateAction<ZoomRegion[]>>;
	selectedZoomId: string | null;
	setSelectedZoomId: Dispatch<SetStateAction<string | null>>;
	setSelectedAnnotationId: Dispatch<SetStateAction<string | null>>;
	setSelectedAudioId: Dispatch<SetStateAction<string | null>>;
	setSelectedCaptionId: Dispatch<SetStateAction<string | null>>;
	setActiveEffectSection: Dispatch<SetStateAction<EditorEffectSection>>;
	nextZoomIdRef: MutableRefObject<number>;
}

export function useZoomRegionCommands({
	setSelectedClipId,
	setZoomRegions,
	selectedZoomId,
	setSelectedZoomId,
	setSelectedAnnotationId,
	setSelectedAudioId,
	setSelectedCaptionId,
	setActiveEffectSection,
	nextZoomIdRef,
}: UseZoomRegionCommandsParams) {
	const handleSelectZoom = useCallback(
		(id: string | null) => {
			setSelectedZoomId(id);
			if (id) {
				setActiveEffectSection("zoom");
				setSelectedAnnotationId(null);
				setSelectedClipId(null);
				setSelectedAudioId(null);
				setSelectedCaptionId(null);
			} else {
				setActiveEffectSection((section) => (section === "zoom" ? "scene" : section));
			}
		},
		[
			setActiveEffectSection,
			setSelectedAnnotationId,
			setSelectedClipId,
			setSelectedAudioId,
			setSelectedCaptionId,
			setSelectedZoomId,
		],
	);

	const handleZoomAdded = useCallback(
		(span: Span) => {
			const id = `zoom-${nextZoomIdRef.current++}`;
			const depth = DEFAULT_ZOOM_DEPTH;
			const newRegion: ZoomRegion = {
				id,
				startMs: Math.round(span.start),
				endMs: Math.round(span.end),
				depth,
				focus: clampFocusToDepth({ cx: 0.5, cy: 0.5 }, depth),
				focusSpace: "viewport",
				// Mode describes camera tracking behavior, not how the region was created.
				mode: "auto",
			};
			setZoomRegions((current) => [...current, newRegion]);
			setSelectedZoomId(id);
			setSelectedAnnotationId(null);
			setSelectedClipId(null);
			setSelectedCaptionId(null);
		},
		[
			nextZoomIdRef,
			setSelectedAnnotationId,
			setSelectedClipId,
			setSelectedCaptionId,
			setSelectedZoomId,
			setZoomRegions,
		],
	);

	const handleZoomSuggested = useCallback(
		(span: Span, focus: ZoomFocus, mode: ZoomMode = "auto") => {
			const depth = mode === "manual" ? DEFAULT_ZOOM_DEPTH : DEFAULT_AUTO_ZOOM_DEPTH;
			const newRegion: ZoomRegion = {
				id: `zoom-${nextZoomIdRef.current++}`,
				startMs: Math.round(span.start),
				endMs: Math.round(span.end),
				depth,
				focus: clampFocusToDepth(focus, depth),
				focusSpace: "source",
				mode,
			};
			setZoomRegions((current) => [...current, newRegion]);
		},
		[nextZoomIdRef, setZoomRegions],
	);

	const handleZoomSpanChange = useCallback(
		(id: string, span: Span) => {
			setZoomRegions((current) =>
				current.map((region) =>
					region.id === id
						? {
								...region,
								startMs: Math.round(span.start),
								endMs: Math.round(span.end),
							}
						: region,
				),
			);
		},
		[setZoomRegions],
	);
	const handleZoomFocusChange = useCallback(
		(id: string, focus: ZoomFocus) => {
			setZoomRegions((current) =>
				current.map((region) =>
					region.id === id
						? {
								...region,
								focus: clampFocusToDepth(focus, region.depth),
								focusSpace: "viewport",
							}
						: region,
				),
			);
		},
		[setZoomRegions],
	);
	const handleZoomDepthChange = useCallback(
		(depth: ZoomDepth) => {
			if (!selectedZoomId) return;
			setZoomRegions((current) =>
				current.map((region) =>
					region.id === selectedZoomId
						? { ...region, depth, focus: clampFocusToDepth(region.focus, depth) }
						: region,
				),
			);
		},
		[selectedZoomId, setZoomRegions],
	);
	const handleZoomModeChange = useCallback(
		(mode: ZoomMode) => {
			if (!selectedZoomId) return;
			setZoomRegions((current) =>
				current.map((region) =>
					region.id === selectedZoomId
						? { ...region, mode, focusSpace: getZoomFocusSpace(region) }
						: region,
				),
			);
		},
		[selectedZoomId, setZoomRegions],
	);
	const handleZoomDelete = useCallback(
		(target: string | readonly string[]) => {
			const ids = new Set(typeof target === "string" ? [target] : target);
			setZoomRegions((current) => current.filter((region) => !ids.has(region.id)));
			if (selectedZoomId && ids.has(selectedZoomId)) setSelectedZoomId(null);
		},
		[selectedZoomId, setSelectedZoomId, setZoomRegions],
	);
	const handleClearZooms = useCallback(() => {
		setZoomRegions((current) => (current.length > 0 ? [] : current));
	}, [setZoomRegions]);

	useEffect(() => {
		const offAdd = window.electronAPI?.onAgentAddZoom?.((payload) => {
			const id = `zoom-${nextZoomIdRef.current++}`;
			const depth = payload.depth ?? DEFAULT_ZOOM_DEPTH;
			const rawFocus = {
				cx: typeof payload.cx === "number" ? payload.cx : 0.5,
				cy: typeof payload.cy === "number" ? payload.cy : 0.5,
			};
			const newRegion: ZoomRegion = {
				id,
				startMs: Math.round(payload.startMs),
				endMs: Math.round(payload.endMs),
				depth,
				focus: clampFocusToDepth(rawFocus, depth),
				focusSpace: "viewport",
				mode: payload.mode ?? "auto",
			};
			setZoomRegions((current) => [...current, newRegion]);
			setSelectedZoomId(id);
			setActiveEffectSection("zoom");
		});
		const offFocus = window.electronAPI?.onAgentUpdateZoomFocus?.((payload) => {
			setZoomRegions((current) => {
				const targetId = payload.id ?? selectedZoomId ?? current[current.length - 1]?.id;
				if (!targetId) return current;
				return current.map((region) => {
					if (region.id !== targetId) return region;
					const nextDepth = payload.depth ?? region.depth;
					return {
						...region,
						depth: nextDepth,
						focus: clampFocusToDepth({ cx: payload.cx, cy: payload.cy }, nextDepth),
						focusSpace: "viewport",
					};
				});
			});
		});
		return () => {
			offAdd?.();
			offFocus?.();
		};
	}, [nextZoomIdRef, selectedZoomId, setActiveEffectSection, setSelectedZoomId, setZoomRegions]);

	return {
		handleSelectZoom,
		handleZoomAdded,
		handleZoomSuggested,
		handleZoomSpanChange,
		handleZoomFocusChange,
		handleZoomDepthChange,
		handleZoomModeChange,
		handleZoomDelete,
		handleClearZooms,
	};
}
