'use client'

import dynamic from 'next/dynamic'

// The package reads navigator during render.
const LiquidGlass = dynamic(() => import('liquid-glass-react'), { ssr: false })

export default function LiquidGlassLayer({
    radius = 100,
}: {
    radius?: number
}) {
    return (
        <div className="liquid-glass-layer" aria-hidden="true">
            <LiquidGlass
                className="liquid-glass-optics"
                style={{ position: 'absolute', top: '50%', left: '50%' }}
                padding="0"
                cornerRadius={radius}
                displacementScale={32}
                blurAmount={0.3}
                aberrationIntensity={1}
                elasticity={0}
            >
                <div className="liquid-glass-fill" />
            </LiquidGlass>
        </div>
    )
}
