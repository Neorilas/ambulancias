import { Component } from 'react';
import { recargarConVersionNueva } from '../../utils/appDesactualizada.js';

/**
 * Red de seguridad de toda la app (2026-12-09). Sin ella, un error al pintar
 * —el más habitual, una pantalla `lazy()` cuyo chunk ya no está en el
 * servidor tras un deploy— desmontaba React entero y dejaba la pantalla en
 * blanco, sin menú ni botón. Va dentro de `App`, por debajo de
 * `AvisoAppDesactualizada`, para que ese aviso siga viéndose encima.
 * El error sigue llegando a `reporteErrores` (React lo relanza a `window`).
 */
export default class FalloPantalla extends Component {
  constructor(props) {
    super(props);
    this.state = { fallo: false, recargando: false };
  }

  static getDerivedStateFromError() {
    return { fallo: true };
  }

  recargar = () => {
    this.setState({ recargando: true });
    recargarConVersionNueva();
  };

  render() {
    if (!this.state.fallo) return this.props.children;
    return (
      <div role="alert" className="flex min-h-screen items-center justify-center p-4 pt-[var(--safe-top)]">
        <div className="w-full max-w-sm rounded-xl bg-superficie p-6 text-center shadow-xl">
          <h2 className="text-lg font-semibold text-gray-900">No se ha podido cargar esta pantalla</h2>
          <p className="mt-2 text-sm text-gray-600">
            Comprueba la conexión y recarga; no se cierra la sesión.
          </p>
          <button
            type="button"
            className="btn-primary mt-5 w-full"
            onClick={this.recargar}
            disabled={this.state.recargando}
          >
            {this.state.recargando ? 'Recargando…' : 'Recargar'}
          </button>
        </div>
      </div>
    );
  }
}
