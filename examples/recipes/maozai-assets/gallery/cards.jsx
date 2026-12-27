import React, { useState, useEffect, useRef } from "react";
import { Button, LinkButton } from "@cloudflare/kumo/components/button";
import { Checkbox } from "@cloudflare/kumo/components/checkbox";
import { Dialog } from "@cloudflare/kumo/components/dialog";
import {
  CaretLeftIcon,
  CaretRightIcon,
  DownloadSimpleIcon,
  FileTextIcon,
  FileCodeIcon,
  FilmStripIcon,
  ImageBrokenIcon,
  PlayIcon,
  XIcon,
} from "@phosphor-icons/react";
import { bytes } from "./catalog.mjs";

function Placeholder({ file }) {
  const Icon =
    file.kind === "video"
      ? FilmStripIcon
      : file.kind === "image"
        ? ImageBrokenIcon
        : file.ext === "MD"
          ? FileTextIcon
          : FileCodeIcon;
  return (
    <span className="placeholder">
      <Icon size={42} weight="duotone" />
      {file.ext}
    </span>
  );
}

function Thumbnail({ file }) {
  const element = useRef(null);
  const [visible, setVisible] = useState(false);
  const [broken, setBroken] = useState(false);
  const [ratio, setRatio] = useState(1.48);
  const [duration, setDuration] = useState("");
  useEffect(() => {
    if (file.kind === "file") return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0].isIntersecting) {
          setVisible(true);
          observer.disconnect();
        }
      },
      { rootMargin: "120px" },
    );
    observer.observe(element.current);
    return () => observer.disconnect();
  }, [file]);
  const fit = (w, h) => {
    if (w && h) setRatio(Math.min(1.85, Math.max(0.75, w / h)));
  };
  const src = file.url + (file.kind === "image" ? "?preview=thumb" : "?preview=1");
  return (
    <span ref={element} className={"thumbnail " + file.kind} style={{ aspectRatio: ratio }}>
      {broken || file.kind === "file" ? (
        <Placeholder file={file} />
      ) : (
        visible &&
        (file.kind === "image" ? (
          <img
            src={src}
            alt=""
            decoding="async"
            onLoad={({ target: t }) => fit(t.naturalWidth, t.naturalHeight)}
            onError={() => setBroken(true)}
          />
        ) : (
          <video
            aria-hidden="true"
            muted
            playsInline
            preload="metadata"
            src={src + "#t=0.1"}
            onError={() => setBroken(true)}
            onLoadedMetadata={({ target: t }) => {
              fit(t.videoWidth, t.videoHeight);
              if (Number.isFinite(t.duration))
                setDuration(Math.floor(t.duration / 60) + ":" + String(Math.floor(t.duration % 60)).padStart(2, "0"));
            }}
          />
        ))
      )}
      {file.kind === "video" && !broken && (
        <>
          <span className="play">
            <PlayIcon size={19} weight="fill" />
          </span>
          {duration && <span className="duration">{duration}</span>}
        </>
      )}
    </span>
  );
}

function Card({ file, selected, onCheck, onOpen }) {
  return (
    <article className={"asset" + (selected ? " chosen" : "")}>
      <div className="pick">
        <Checkbox aria-label={"选择 " + file.name} checked={selected} onCheckedChange={onCheck} />
      </div>
      <button className="openAsset" onClick={onOpen} title={file.path} aria-label={"查看 " + file.name}>
        <Thumbnail file={file} />
        <span className="caption">
          <strong>{file.name}</strong>
          <span>
            {file.ext} <i>·</i> {bytes(file.size)}
          </span>
        </span>
        <span className="folderLine">{file.directory || "其他"}</span>
      </button>
      <LinkButton
        variant="ghost"
        shape="square"
        size="sm"
        className="quick"
        aria-label={"下载 " + file.name}
        href={file.url}
        download={file.name}
      >
        <DownloadSimpleIcon size={17} />
      </LinkButton>
    </article>
  );
}

export function Gallery({ files, view, selection, toggle, open }) {
  const grid = useRef(null);
  const [columns, setColumns] = useState(0);
  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => {
      const w = entry.contentRect.width;
      setColumns(w < 340 ? 1 : w < 680 ? 2 : w < 965 ? 3 : w < 1280 ? 4 : 5);
    });
    observer.observe(grid.current);
    return () => observer.disconnect();
  }, []);
  const count = view === "list" ? 1 : Math.min(columns, Math.max(1, files.length));
  if (!count) return <div className="gallery" ref={grid} />;
  const cols = Array.from({ length: count }, () => []);
  files.forEach((file, i) =>
    cols[i % count].push(
      <Card
        key={file.url}
        file={file}
        selected={selection.has(file)}
        onCheck={() => toggle(file)}
        onOpen={() => open(i)}
      />,
    ),
  );
  return (
    <div className={"gallery " + view} ref={grid}>
      {cols.map((cards, i) => (
        <div className="column" key={i}>
          {cards}
        </div>
      ))}
    </div>
  );
}

function FullMedia({ file }) {
  const [failed, setFailed] = useState(false);
  if (failed || file.kind === "file")
    return (
      <div className="notSupported">
        <Placeholder file={file} />
        <p>{failed ? "浏览器无法预览，请下载原件查看" : "此格式请下载原件查看"}</p>
      </div>
    );
  const src = file.url + "?preview=1";
  return file.kind === "image" ? (
    <img src={src} alt={file.name} onError={() => setFailed(true)} />
  ) : (
    <video src={src} controls autoPlay playsInline onError={() => setFailed(true)} />
  );
}

export function Viewer({ files, index, open }) {
  const file = files[index],
    canGo = files.length > 1;
  const move = (delta) => open((index + delta + files.length) % files.length);
  useEffect(() => {
    function key(e) {
      if (e.target.tagName === "VIDEO" || !canGo) return;
      if (e.key === "ArrowLeft") move(-1);
      if (e.key === "ArrowRight") move(1);
    }
    document.addEventListener("keydown", key);
    return () => document.removeEventListener("keydown", key);
  });
  return (
    <Dialog.Root
      open
      onOpenChange={(v) => {
        if (!v) open(null);
      }}
    >
      <Dialog className="viewer">
        <div className="previewHeader">
          <div>
            <Dialog.Title className="fileTitle">{file.name}</Dialog.Title>
            <Dialog.Description className="details">
              {file.directory ? file.directory + " · " : ""}
              {bytes(file.size)}
            </Dialog.Description>
          </div>
          <Button variant="ghost" shape="square" aria-label="关闭预览" onClick={() => open(null)}>
            <XIcon size={20} />
          </Button>
        </div>
        <div className="previewStage">
          <FullMedia key={file.url} file={file} />
        </div>
        <div className="previewFooter">
          <div className="pager">
            {canGo && (
              <Button variant="outline" shape="square" aria-label="上一个" onClick={() => move(-1)}>
                <CaretLeftIcon />
              </Button>
            )}
            <span>
              {index + 1} / {files.length}
            </span>
            {canGo && (
              <Button variant="outline" shape="square" aria-label="下一个" onClick={() => move(1)}>
                <CaretRightIcon />
              </Button>
            )}
          </div>
          <LinkButton variant="primary" icon={DownloadSimpleIcon} href={file.url} download={file.name}>
            下载原件
          </LinkButton>
        </div>
      </Dialog>
    </Dialog.Root>
  );
}
